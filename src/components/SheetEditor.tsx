import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { createUniver, LocaleType, mergeLocales } from "@univerjs/presets";
import { UniverSheetsCorePreset } from "@univerjs/preset-sheets-core";
import UniverPresetSheetsCoreZhCN from "@univerjs/preset-sheets-core/locales/zh-CN";
import "@univerjs/sheets-numfmt/facade";
import "@univerjs/sheets-conditional-formatting/facade";
import "@univerjs/sheets-data-validation/facade";
import { CFNumberOperator, CFValueType, IIconSetType, UniverSheetsConditionalFormattingPlugin } from "@univerjs/sheets-conditional-formatting";
import { UniverSheetsConditionalFormattingUIPlugin } from "@univerjs/sheets-conditional-formatting-ui";
import { UniverSheetsDataValidationPlugin } from "@univerjs/sheets-data-validation";
import { UniverSheetsDataValidationUIPlugin } from "@univerjs/sheets-data-validation-ui";
import UniverSheetsDataValidationZhCN from "@univerjs/sheets-data-validation/locale/zh-CN";
import UniverSheetsDataValidationUIZhCN from "@univerjs/sheets-data-validation-ui/locale/zh-CN";
import type { FUniver } from "@univerjs/presets";
import type { FRange, FWorkbook, FWorksheet } from "@univerjs/sheets/facade";
import type { IWorkbookData } from "@univerjs/core";
import { WrapStrategy } from "@univerjs/core";
import LuckyExcel from "@mertdeveci55/univer-import-export";
import { FORMULA_COUNT, searchFormulas, suggestFormulas } from "../lib/formulas";
import type { FormulaInfo } from "../lib/formulas";
import {
  CHART_TYPE_LABEL,
  cfStorageKey,
  chartSlot,
  chartStorageKey,
  loadCfRules,
  loadCharts,
  makeChartId,
  normalizeChartData,
  parseA1Range,
  saveCfRules,
  saveCharts,
} from "../lib/charts";
import type { ChartData, ChartSpec, ChartType } from "../lib/charts";
import {
  addressOf,
  commentStorageKey,
  imageStorageKey,
  loadComments,
  loadImages,
  makeCommentId,
  makeImageId,
  normalizeComments,
  normalizeImages,
  saveComments,
  saveImages,
} from "../lib/annotations";
import type { CellComment, SheetImage } from "../lib/annotations";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { copyText, readFileBytes } from "../lib/tauri";
import { ChartCard, ChartStudio } from "./ChartLayer";
import { CommentPanel, ImageCard } from "./Annotations";
import { NativeDrawings } from "./NativeDrawings";
import { prepareWorkbookForImport } from "../lib/importSanitize";
import { EMPTY_OVERLAY, parseNativeOverlay, rasterizeMetafiles } from "../lib/nativeView";
import type { NativeOverlay, SkeletonLike } from "../lib/nativeView";
import { getNativeExtras } from "../lib/nativeExtras";
import { SheetSkeletonService } from "@univerjs/sheets";
import { CellTools } from "./CellTools";
import type { CellToolAction, CellToolState } from "./CellTools";
import { ValidationPanel } from "./ValidationPanel";
import type { ValidationDraft, ValidationSummary } from "./ValidationPanel";
import { PivotPanel } from "./PivotPanel";
import type { PivotSource } from "./PivotPanel";
import { buildPivot, PIVOT_AGGREGATE_LABEL } from "../lib/pivot";
import type { PivotSpec } from "../lib/pivot";
import { DataToolbar } from "./DataToolbar";
import type {
  DataContext,
  FilterCondition,
  FilterInfo,
  FilterMode,
  FilterOperator,
  SheetTab,
  SortKey,
} from "./DataToolbar";
import { FormulaHelper } from "./FormulaHelper";
import { FormatToolbar } from "./FormatToolbar";
import type { BrushMode } from "./FormatToolbar";
import { StyleLibraryPanel } from "./StyleLibraryPanel";
import { NameManagerPanel } from "./NameManagerPanel";
import {
  applySnapshot,
  captureSnapshot,
  loadNamedStyles,
  makeStyleId,
  normalizeNamedStyles,
  saveNamedStyles,
  styleStorageKey,
  validateStyleName,
} from "../lib/namedStyles";
import type { NamedCellStyle, NamedStyleSnapshot } from "../lib/namedStyles";
import { IconFolder, IconGrid, IconPlus, IconPrint, IconSave, IconSearch } from "./Icons";
import type { FormatCommand, FormatState } from "./FormatToolbar";
import { PrintStudio } from "./PrintStudio";
import {
  buildPrintPreview,
  loadPrintSettings,
  normalizePrintSettings,
  printStorageKey,
  savePrintSettings,
} from "../lib/print";
import type { PrintPreview, PrintSettings } from "../lib/print";
import { columnLabel, shiftFormulaRows, valuesToCsv } from "../lib/data";
import type { CsvCell } from "../lib/data";
import {
  applyValidationRecords,
  collectValidationRecords,
  readValidationRecords,
  writeValidationRecords,
} from "../lib/validationIO";
import type { SheetValidationRecords } from "../lib/validationIO";
import { applyConditionalFormats, readConditionalFormats, writeConditionalFormats } from "../lib/condFormatIO";
import type { CfSpec, CfWorkbookSheet } from "../lib/condFormatIO";
import { sanitizePackageRelationships } from "../lib/xlsxSanitize";
import {
  makeDefinedNameId,
  normalizeRef,
  readDefinedNames,
  validateDefinedNameName,
  validateDefinedNameRef,
  writeDefinedNames,
  expandNamesInFormula,
  formulaReferencesName,
  replaceNameInFormula,
} from "../lib/definedNames";
import type { DefinedNameEntry } from "../lib/definedNames";
import type { FDataValidation } from "@univerjs/sheets-data-validation/facade";
import type { WorkbookMeta } from "../lib/workbookMeta";

/**
 * 从 Univer 注入器解析撤销 / 重做服务。
 * 门面（FUniver）没有暴露该服务，而 core 也未把 `IUndoRedoService` 标识作为值导出；
 * 注入器的依赖表以标识对象为键，这里按标识的名称（`toString`）在已注册键中找回原始标识，
 * 避免再次 `createIdentifier` 触发红迪“标识已存在”的控制台告警。
 */
type UndoRedoGroupService = {
  beginUndoRedoGroup: (unitId: string, groupId: string, mode?: "replace" | "append") => {
    dispose: () => void;
  };
};

function resolveUndoRedoService(
  injector: { get: (id: unknown) => unknown } | null | undefined,
): UndoRedoGroupService | null {
  if (!injector) return null;
  try {
    const collection = (injector as unknown as { dependencyCollection?: { dependencyMap?: Map<unknown, unknown> } })
      .dependencyCollection;
    const map = collection?.dependencyMap;
    if (!map) return null;
    const key = [...map.keys()].find((item) => String(item) === "univer.undo-redo.service");
    if (!key) return null;
    return injector.get(key) as UndoRedoGroupService;
  } catch {
    return null;
  }
}


const VALIDATION_TYPE_LABEL: Record<string, string> = {
  list: "下拉列表",
  listMultiple: "多选列表",
  whole: "整数",
  decimal: "数值",
  date: "日期",
  time: "时间",
  textLength: "文本长度",
  custom: "自定义公式",
  checkbox: "复选框",
  any: "任意值",
  none: "无",
};

const VALIDATION_OPERATOR_LABEL: Record<string, string> = {
  between: "介于",
  notBetween: "不介于",
  equal: "等于",
  notEqual: "不等于",
  greaterThan: "大于",
  greaterThanOrEqual: "大于等于",
  lessThan: "小于",
  lessThanOrEqual: "小于等于",
};

function validationListText(raw: string | undefined, separator = " / "): string {
  let text = (raw ?? "").trim();
  if (!text) return "";
  if (text.startsWith("=")) {
    const ref = text.replace(/^=/, "");
    return ref;
  }
  if (text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1).replace(/""/g, '"');
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed.map((item) => String(item)).join(separator);
  } catch {
    /* 非 JSON 列表按分隔符处理 */
  }
  return text
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean)
    .join(separator);
}

function summarizeValidationRule(rule: FDataValidation): {
  type: string;
  detail: string;
  range: string;
  kind?: "list" | "between" | "greater" | "less" | "equal";
  values?: string;
  min?: string;
  max?: string;
  num?: string;
  integer?: boolean;
  allowBlank?: boolean;
  message?: string;
} {
  const type = String(rule.getCriteriaType());
  const [operator, first, second] = rule.getCriteriaValues();
  let detail = "";
  let kind: "list" | "between" | "greater" | "less" | "equal" | undefined;
  let values = "";
  if (type === "list" || type === "listMultiple") {
    detail = validationListText(first);
    values = validationListText(first, ", ");
    kind = "list";
  } else if (type === "whole" || type === "decimal" || type === "date" || type === "time") {
    const op = VALIDATION_OPERATOR_LABEL[operator ?? ""] ?? operator ?? "";
    detail = [op, first, second].filter((item) => item !== undefined && item !== "").join(" ");
    if (operator === "between" || operator === "notBetween") kind = "between";
    else if (operator === "equal" || operator === "notEqual") kind = "equal";
    else if ((operator ?? "").startsWith("greater")) kind = "greater";
    else if ((operator ?? "").startsWith("less")) kind = "less";
  } else if (type === "custom") {
    detail = first ?? "";
  }
  const range = rule
    .getRanges()
    .map((item) => item.getA1Notation().replaceAll("$", ""))
    .join(", ");
  return {
    type: VALIDATION_TYPE_LABEL[type] ?? type,
    detail,
    range,
    kind,
    values,
    min: first,
    max: second,
    num: first,
    integer: type === "whole",
    allowBlank: rule.rule.allowBlank !== false,
    message: rule.rule.error,
  };
}


export type EditorHandle = {
  saveBuffer: () => Promise<Uint8Array>;
  workbookMeta: () => WorkbookMeta;
  isEditing: () => boolean;
  openFind: (replace?: boolean) => void;
  findState: () => { open: boolean; query: string; matches: number; index: number };
  getSnapshot: () => IWorkbookData | null;
  undo: () => void;
  redo: () => void;
  sheetCount: () => number;
  selectCell: (row: number, column: number) => void;
  selectRange: (startRow: number, startColumn: number, endRow: number, endColumn: number) => void;
  selectionA1: () => string | null;
  conditionalRuleCount: () => number;
  applyConditional: (kind: "scale" | "bar" | "icons" | "formula" | "clear", formula?: string) => void;
  copyConditionalTo: (path: string, name: string) => void;
  validationCount: () => number;
  validationForCell: (row: number, column: number) => { type: string; detail: string; range: string } | null;
  validationStatus: (row: number, column: number) => Promise<string | null>;
  openPivot: () => boolean;
  cellStyle: (row: number, column: number) => Record<string, unknown> | null;
  sortBy: (direction: "asc" | "desc", column?: number) => { ok: boolean; message: string };
  sortByKeys: (keys: SortKey[]) => { ok: boolean; message: string };
  filterBy: (column: number, operator: FilterOperator, value: string) => { ok: boolean; message: string };
  filterByConditions: (conditions: FilterCondition[], mode?: FilterMode) => { ok: boolean; message: string };
  clearFilter: () => void;
  filterInfo: () => FilterInfo | null;
  freeze: (kind: "first-row" | "first-col" | "at-cell" | "none") => { ok: boolean; message: string };
  freezeState: () => { rows: number; columns: number } | null;
  sheetNames: () => string[];
  activeSheetName: () => string;
  renameSheet: (name: string) => boolean;
  setSheetColor: (sheetId: string, color: string) => boolean;
  sheetTabs: () => { id: string; name: string; color?: string }[];
  duplicateSheet: () => string | null;
  addSheet: () => void;
  deleteSheet: () => boolean;
  csvText: () => string;
  hiddenRows: () => number;
  openPrint: () => void;
  addImage: (dataUrl: string, name: string) => boolean;
  commentCount: () => number;
  imageCount: () => number;
  nativeCounts: () => { images: number; charts: number; comments: number; visibleAnchors: number };
  printInfo: () => {
    open: boolean;
    settings: PrintSettings;
    preview: {
      areaA1: string;
      pageCount: number;
      scale: number;
      error: string;
      pages: { number: number; total: number; rows: number; width: number; firstCell: string }[];
    } | null;
  };
  listStyles: () => NamedCellStyle[];
  applyFormat: (command: FormatCommand) => void;
  saveStyle: (name: string) => { ok: boolean; message: string };
  applyStyle: (id: string) => { ok: boolean; message: string };
  renameStyle: (id: string, name: string) => { ok: boolean; message: string };
  deleteStyle: (id: string) => { ok: boolean; message: string };
  listDefinedNames: () => DefinedNameEntry[];
  saveDefinedName: (name: string, ref: string) => { ok: boolean; message: string };
  renameDefinedName: (id: string, name: string) => { ok: boolean; message: string };
  deleteDefinedName: (id: string) => { ok: boolean; message: string };
  setCell: (row: number, column: number, text: string) => void;
  cellFormula: (row: number, column: number) => string | null;
  namesPanelOpen: () => boolean;
  openNames: () => void;
  brushState: () => { mode: BrushMode; source: string };
  armBrush: (mode: "single" | "locked") => { ok: boolean; message: string };
  cancelBrush: () => void;
  stylesPanelOpen: () => boolean;
};

type Props = {
  docKey: string;
  docPath: string | null;
  name: string;
  bytes: Uint8Array | null;
  dark: boolean;
  ribbonTab: string;
  initialRows?: CsvCell[][] | null;
  initialSheetName?: string;
  onReady: (sheets: number) => void;
  onSheetCount: (sheets: number) => void;
  onDirty: () => void;
  onError: (message: string) => void;
  onInfo: (message: string) => void;
  onCsvImport: () => void;
  onCsvExport: () => void;
  onSave: () => void;
  onState: (state: "loading" | "ready" | "error", message?: string) => void;
};

const DEFAULT_FORMAT: FormatState = {
  bold: false,
  italic: false,
  underline: false,
  fontFamily: "",
  fontSize: 12,
  fontColor: "#16241d",
  fill: "",
  horizontal: "left",
  numberFormat: "General",
};

const EMPTY_CHART_DATA: ChartData = { labels: [], series: [], hasHeader: false };

const EMPTY_DATA_CONTEXT: DataContext = {
  rangeA1: "A1",
  currentColumn: 0,
  currentLabel: "A 列",
  columns: [{ index: 0, label: "A 列" }],
  rowCount: 1,
};

const EMPTY_CELL_TOOLS: CellToolState = {
  merged: false,
  wrap: false,
  vertical: "middle",
};

type FilterScope = {
  sheetId: string;
  startRow: number;
  endRow: number;
  anchorRow: number;
  anchorColumn: number;
};

function cellPrimitive(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  if ("v" in record) return cellPrimitive(record.v);
  if ("text" in record) return record.text;
  if ("body" in record && record.body && typeof record.body === "object") {
    const body = record.body as { dataStream?: string };
    if (typeof body.dataStream === "string") return body.dataStream;
  }
  return value;
}

function toCellText(value: unknown): string {
  const primitive = cellPrimitive(value);
  if (primitive === null || primitive === undefined) return "";
  return typeof primitive === "string" ? primitive : String(primitive);
}

function replaceTextAll(source: string, query: string, replacement: string, caseSensitive: boolean): string {
  if (!query) return source;
  const haystack = caseSensitive ? source : source.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  let from = 0;
  let out = "";
  while (from <= haystack.length) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) {
      out += source.slice(from);
      break;
    }
    out += source.slice(from, at) + replacement;
    from = at + needle.length;
  }
  return out;
}

function numericLike(value: unknown): number | null {
  const primitive = cellPrimitive(value);
  if (typeof primitive === "number" && Number.isFinite(primitive)) return primitive;
  if (typeof primitive === "string") {
    let text = primitive.trim();
    if (text === "") return null;
    const percent = text.endsWith("%");
    if (percent) text = text.slice(0, -1);
    text = text.replace(/[,\s，]/g, "").replace(/^[¥￥$€£]/, "");
    if (text.startsWith("(") && text.endsWith(")")) text = `-${text.slice(1, -1)}`;
    if (!/^-?(?:\d+|\d*\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return null;
    const parsed = Number(text);
    if (!Number.isFinite(parsed)) return null;
    return percent ? parsed / 100 : parsed;
  }
  return null;
}

function detectHeaderRow(values: unknown[][]): boolean {
  const first = values[0] ?? [];
  const second = values[1] ?? [];
  const labels = first.filter((cell) => toCellText(cell).trim() !== "");
  if (labels.length === 0) return false;
  const allLabelsText = labels.every((cell) => numericLike(cell) === null && toCellText(cell).trim() !== "");
  const secondHasNumber = second.some((cell) => numericLike(cell) !== null);
  return allLabelsText && secondHasNumber;
}

function filterOperatorLabel(operator: FilterOperator): string {
  if (operator === "contains") return "包含";
  if (operator === "eq") return "等于";
  if (operator === "ne") return "不等于";
  if (operator === "gt") return "大于";
  return "小于";
}

function matchFilter(value: unknown, operator: FilterOperator, needle: string): boolean {
  const text = toCellText(value);
  if (operator === "contains") return text.toLowerCase().includes(needle.toLowerCase());
  const leftNumber = numericLike(value);
  const rightNumber = numericLike(needle);
  if (leftNumber !== null && rightNumber !== null) {
    if (operator === "eq") return leftNumber === rightNumber;
    if (operator === "ne") return leftNumber !== rightNumber;
    if (operator === "gt") return leftNumber > rightNumber;
    return leftNumber < rightNumber;
  }
  if (operator === "eq") return text === needle;
  if (operator === "ne") return text !== needle;
  if (operator === "gt") return text.localeCompare(needle, "zh-CN") > 0;
  return text.localeCompare(needle, "zh-CN") < 0;
}

function columnLetter(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function formulaToken(text: string, caret: number): string | null {
  const before = text.slice(0, Math.max(0, caret));
  if (!before.startsWith("=")) return null;
  if (before === "=") return "";
  const match = before.match(/([A-Za-z][A-Za-z0-9._]*)$/);
  if (!match) return null;
  if (match[1].length < 2) return null;
  const start = before.length - match[1].length;
  const lead = before.charAt(start - 1);
  if (start !== 1 && !["(", ",", "+", "-", "*", "/", "^", "&", "<", ">", "="].includes(lead)) {
    return null;
  }
  return match[1];
}

function normalizeFormulas(snapshot: IWorkbookData): IWorkbookData {
  for (const sheet of Object.values(snapshot.sheets ?? {})) {
    const cells = sheet?.cellData;
    if (!cells) continue;
    for (const row of Object.values(cells)) {
      if (!row) continue;
      for (const cell of Object.values(row)) {
        if (!cell || typeof cell !== "object") continue;
        const record = cell as { v?: unknown; f?: string };
        if (record.f) {
          // 缓存值可能与实际数据不一致，统一交给公式引擎重算
          delete record.v;
          continue;
        }
        if (typeof record.v === "string" && record.v.startsWith("=")) {
          record.f = record.v;
          delete record.v;
        }
      }
    }
  }
  return snapshot;
}

/** 部分 xlsx 不带行高/列宽，桥接库会给出 h=0 / w=0，导致网格整块空白 */
function normalizeLayout(snapshot: IWorkbookData): IWorkbookData {
  for (const sheet of Object.values(snapshot.sheets ?? {})) {
    if (!sheet) continue;
    const rowHeight =
      typeof sheet.defaultRowHeight === "number" && sheet.defaultRowHeight > 0
        ? sheet.defaultRowHeight
        : 24;
    const columnWidth =
      typeof sheet.defaultColumnWidth === "number" && sheet.defaultColumnWidth > 0
        ? sheet.defaultColumnWidth
        : 72;
    sheet.defaultRowHeight = rowHeight;
    sheet.defaultColumnWidth = columnWidth;
    const rows = sheet.rowData as
      | Record<string, { h?: number; ah?: number; hd?: number }>
      | undefined;
    for (const row of Object.values(rows ?? {})) {
      if (!row || row.hd === 1) continue;
      if (typeof row.h === "number" && row.h <= 0) row.h = rowHeight;
      if (!(typeof row.ah === "number" && row.ah > 0)) row.ah = rowHeight;
    }
    const columns = sheet.columnData as Record<string, { w?: number; hd?: number }> | undefined;
    for (const column of Object.values(columns ?? {})) {
      if (!column) continue;
      if (typeof column.w === "number" && column.w <= 0 && column.hd !== 1) column.w = columnWidth;
    }
  }
  return snapshot;
}

function normalizeSnapshot(snapshot: IWorkbookData): IWorkbookData {
  return normalizeLayout(normalizeFormulas(snapshot));
}

async function xlsxToSnapshot(bytes: Uint8Array, name: string): Promise<IWorkbookData> {
  // 带 EMF/WMF 的包先洗一遍，否则桥接库会在错误重试里死循环，整张表卡在骨架屏
  let prepared = bytes;
  try {
    prepared = await prepareWorkbookForImport(bytes, name);
  } catch {
    prepared = bytes;
  }
  return new Promise((resolve, reject) => {
    const owner = new ArrayBuffer(prepared.byteLength);
    new Uint8Array(owner).set(prepared);
    const file = new File([owner], name || "workbook.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    LuckyExcel.transformExcelToUniver(
      file,
      (snapshot) => {
        if (!snapshot) reject(new Error("xlsx 解析结果为空"));
        else resolve(normalizeSnapshot(snapshot));
      },
      (err) => reject(err instanceof Error ? err : new Error(String(err))),
    ).catch((err) => reject(err instanceof Error ? err : new Error(String(err))));
  });
}

/** 桥接库把 Univer 的 vt=3(底端) 写成 Excel 顶端，导出前做一次数值映射 */
function remapVerticalForExport(snapshot: IWorkbookData): IWorkbookData {
  const styles = snapshot.styles as Record<string, Record<string, unknown>> | undefined;
  if (!styles) return snapshot;
  const mapped: Record<string, Record<string, unknown>> = {};
  for (const [id, style] of Object.entries(styles)) {
    const next = { ...style };
    const vertical = Number(next.vt);
    if (vertical === 3) next.vt = 2;
    else if (vertical === 2) next.vt = 0;
    mapped[id] = next;
  }
  return { ...snapshot, styles: mapped as IWorkbookData["styles"] };
}

function snapshotToXlsx(snapshot: IWorkbookData): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    LuckyExcel.transformUniverToExcel({
      snapshot: remapVerticalForExport(snapshot),
      fileName: "soroban.xlsx",
      getBuffer: true,
      success: (buffer) => {
        if (!buffer) {
          reject(new Error("xlsx 生成失败"));
          return;
        }
        resolve(new Uint8Array(buffer as ArrayBuffer));
      },
      error: (err) => reject(err instanceof Error ? err : new Error(String(err))),
    }).catch((err) => reject(err instanceof Error ? err : new Error(String(err))));
  });
}

function readFormatState(range: FRange): FormatState {
  const style = (range.getCellStyleData() ?? {}) as Record<string, unknown>;
  const background = range.getBackground();
  const horizontal = range.getHorizontalAlignment();
  const colorValue = style.cl;
  const fontColor =
    typeof colorValue === "string"
      ? colorValue
      : typeof (colorValue as { rgb?: unknown })?.rgb === "string"
        ? String((colorValue as { rgb: string }).rgb)
        : "#16241d";
  let numberFormat = "General";
  try {
    numberFormat = range.getNumberFormat() || "General";
  } catch {
    /* 数字格式插件未就绪时退回常规 */
  }
  return {
    bold: Number(style.bl) > 0,
    italic: Number(style.it) > 0,
    underline: Boolean(style.ul && Number((style.ul as { s?: number })?.s ?? style.ul) > 0),
    fontFamily: typeof style.ff === "string" ? style.ff : "",
    fontSize: typeof style.fs === "number" && style.fs > 0 ? style.fs : 12,
    fontColor,
    fill: background && background !== "rgb(255, 255, 255)" ? background : "",
    horizontal: horizontal === "center" ? "center" : horizontal === "normal" || horizontal === "right" ? "right" : "left",
    numberFormat,
  };
}

function readCellToolState(sheet: FWorksheet, row: number, column: number): CellToolState {
  const merged = Boolean(sheet.getCellMergeData(row, column));
  let wrap = false;
  let vertical: CellToolState["vertical"] = "middle";
  try {
    const range = sheet.getRange(row, column);
    wrap = range.getWrap();
    const raw = range.getVerticalAlignment();
    if (raw === "top" || raw === "bottom" || raw === "middle") vertical = raw;
  } catch {
    /* 单元格样式未就绪时沿用默认 */
  }
  return { merged, wrap, vertical };
}

/** 开自动换行后按列宽估算行数并固定行高，避免保存重开后文字被压成一行 */
function fitWrappedRows(sheet: FWorksheet, range: FRange): void {
  const values = range.getValues();
  const rowCount = values.length;
  const columnCount = values[0]?.length ?? 0;
  for (let rowOffset = 0; rowOffset < rowCount; rowOffset += 1) {
    let maxLines = 1;
    for (let columnOffset = 0; columnOffset < columnCount; columnOffset += 1) {
      const value = values[rowOffset]?.[columnOffset];
      if (value === null || value === undefined || value === "") continue;
      const row = range.getRow() + rowOffset;
      const column = range.getColumn() + columnOffset;
      const merge = sheet.getCellMergeData(row, column) as unknown as {
        startRow: number;
        endRow: number;
        startColumn: number;
        endColumn: number;
      } | null;
      if (merge && (merge.startRow !== row || merge.startColumn !== column)) continue;
      const endColumn = merge?.endColumn ?? column;
      let width = 0;
      for (let index = column; index <= endColumn; index += 1) width += sheet.getColumnWidth(index);
      const charsPerLine = Math.max(4, Math.floor((width - 8) / 10.5));
      const lines = Math.max(1, Math.ceil(String(value).length / charsPerLine));
      if (lines > maxLines) maxLines = lines;
    }
    if (maxLines > 1) {
      sheet.setRowHeightsForced(range.getRow() + rowOffset, 1, Math.min(409, Math.max(24, maxLines * 24 + 8)));
    }
  }
}

function RibbonGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rb-group">
      <div className="rb-group-body">{children}</div>
      <span className="rb-group-label">{label}</span>
    </div>
  );
}

function RibbonButton({ icon, label, onClick, active = false, disabled = false }: { icon: ReactNode; label: string; onClick: () => void; active?: boolean; disabled?: boolean }) {
  return (
    <button className={`rb-large${active ? " active" : ""}`} onClick={onClick} disabled={disabled} title={label}>
      {icon}
      <span>{label}</span>
    </button>
  );
}

function RibbonChoice({ label, onClick, active = false, disabled = false }: { label: string; onClick: () => void; active?: boolean; disabled?: boolean }) {
  return (
    <button className={`rb-choice${active ? " active" : ""}`} onClick={onClick} disabled={disabled}>
      {label}
    </button>
  );
}

export const SheetEditor = forwardRef<EditorHandle, Props>(function SheetEditor(
  { docKey, docPath, name, bytes, dark, ribbonTab, initialRows, initialSheetName, onReady, onSheetCount, onDirty, onError, onInfo, onCsvImport, onCsvExport, onSave, onState },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<FUniver | null>(null);
  // 保留 Univer 实例以便拿到注入器、访问未在门面暴露的撤销分组服务。
  const univerRef = useRef<{ __getInjector: () => { get: (id: unknown) => unknown } } | null>(null);
  const bookRef = useRef<FWorkbook | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingText, setLoadingText] = useState("正在准备表格…");
  const [activeAddr, setActiveAddr] = useState("A1");
  const [selectionStats, setSelectionStats] = useState<{
    rows: number;
    columns: number;
    filled: number;
    numbers: number;
    sum: number;
    average: number | null;
    max: number | null;
    min: number | null;
  } | null>(null);
  const [statsCopied, setStatsCopied] = useState(false);
  const [selectionMd, setSelectionMd] = useState<string | null>(null);
  const [mdCopied, setMdCopied] = useState(false);
  const [cellText, setCellText] = useState("");
  const [formulaEditing, setFormulaEditing] = useState(false);
  const [caret, setCaret] = useState(0);
  const [suggestPrefix, setSuggestPrefix] = useState<string | null>(null);
  const [suggestIndex, setSuggestIndex] = useState(0);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryQuery, setLibraryQuery] = useState("");
  const [libraryCommon, setLibraryCommon] = useState(false);
  const [libraryIndex, setLibraryIndex] = useState(0);
  const [tabs, setTabs] = useState<SheetTab[]>([]);
  const [findOpen, setFindOpen] = useState(false);
  const [findReplace, setFindReplace] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findReplacement, setFindReplacement] = useState("");
  const [findCase, setFindCase] = useState(false);
  const [findMatches, setFindMatches] = useState<{ row: number; column: number; formula: boolean }[]>([]);
  const [findIndex, setFindIndex] = useState(0);
  const [findNotice, setFindNotice] = useState("");
  const findInputRef = useRef<HTMLInputElement>(null);
  const [activeTab, setActiveTab] = useState("");
  const [formatState, setFormatState] = useState<FormatState>(DEFAULT_FORMAT);
  const [cellToolsOpen, setCellToolsOpen] = useState(false);
  const [cellToolState, setCellToolState] = useState<CellToolState>(EMPTY_CELL_TOOLS);
  const [validationOpen, setValidationOpen] = useState(false);
  const [validationSummary, setValidationSummary] = useState<ValidationSummary>({ count: 0, current: null });
  const [pivotOpen, setPivotOpen] = useState(false);
  const [pivotSource, setPivotSource] = useState<PivotSource | null>(null);
  const [chartOpen, setChartOpen] = useState(false);
  const [chartType, setChartType] = useState<ChartType>("column");
  const [chartTitle, setChartTitle] = useState("");
  const [chartTitleTouched, setChartTitleTouched] = useState(false);
  const [chartRange, setChartRange] = useState("A1:B13");
  const [chartError, setChartError] = useState("");
  const [chartShowValues, setChartShowValues] = useState(false);
  const [chartTick, setChartTick] = useState(0);
  const [charts, setCharts] = useState<ChartSpec[]>([]);
  const [comments, setComments] = useState<CellComment[]>([]);
  const [images, setImages] = useState<SheetImage[]>([]);
  const [nativeOverlay, setNativeOverlay] = useState<NativeOverlay>(EMPTY_OVERLAY);
  const [nativeTick, setNativeTick] = useState(0);
  const [namedStyles, setNamedStyles] = useState<NamedCellStyle[]>([]);
  const [styleLibraryOpen, setStyleLibraryOpen] = useState(false);
  const [definedNames, setDefinedNames] = useState<DefinedNameEntry[]>([]);
  const [nameManagerOpen, setNameManagerOpen] = useState(false);
  const [brushMode, setBrushMode] = useState<BrushMode>("off");
  const [commentOpen, setCommentOpen] = useState(false);
  const [activeRow, setActiveRow] = useState(0);
  const [activeColumn, setActiveColumn] = useState(0);
  const [dataContext, setDataContext] = useState<DataContext>(EMPTY_DATA_CONTEXT);
  const [filterInfo, setFilterInfo] = useState<FilterInfo | null>(null);
  const [freezeInfo, setFreezeInfo] = useState<{ rows: number; columns: number } | null>(null);
  const [printOpen, setPrintOpen] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [printSettings, setPrintSettings] = useState<PrintSettings>(() =>
    loadPrintSettings(printStorageKey(docPath, name)),
  );
  const [printPreview, setPrintPreview] = useState<PrintPreview | null>(null);
  const chartKeyRef = useRef(chartStorageKey(docPath, name));
  const cfKeyRef = useRef(cfStorageKey(docPath, name));
  const printKeyRef = useRef(printStorageKey(docPath, name));
  const commentKeyRef = useRef(commentStorageKey(docPath, name));
  const imageKeyRef = useRef(imageStorageKey(docPath, name));
  const styleKeyRef = useRef(styleStorageKey(docPath, name));
  const brushSnapshotRef = useRef<NamedStyleSnapshot | null>(null);
  const brushSourceRef = useRef("");
  const brushModeRef = useRef<BrushMode>("off");
  const filterScopeRef = useRef<FilterScope | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const skipSelectRef = useRef(false);
  const editingRef = useRef(false);
  const formulaOriginalRef = useRef("");
  const lastEditCellRef = useRef<{ row: number; column: number } | null>(null);
  /** 单元格 -> 含名称的原始公式文本（展开层侧记，用于编辑栏显示与重命名/删除后重提）。 */
  const formulaOriginalsRef = useRef<Map<string, string>>(new Map());
  /** 单元格 -> 删除名称后的固定错误结果（#NAME?）。 */
  const formulaErrorsRef = useRef<Map<string, string>>(new Map());
  /** 侧记撤销栈：每项记录一次侧记变更前的值；撤销/重做需与 Univer 命令栈同步。 */
  const sidecarUndoStackRef = useRef<{ key: string; before: string | null }[]>([]);
  const sidecarRedoStackRef = useRef<{ key: string; before: string | null }[]>([]);
  const callbacksRef = useRef({ onReady, onSheetCount, onDirty, onError, onInfo, onState });
  callbacksRef.current = { onReady, onSheetCount, onDirty, onError, onInfo, onState };
  const suggestions = useMemo(
    () => (suggestPrefix === null ? [] : suggestFormulas(suggestPrefix)),
    [suggestPrefix],
  );
  const libraryItems = useMemo(
    () => searchFormulas(libraryQuery, libraryCommon, 240),
    [libraryQuery, libraryCommon],
  );
  const suggestOpen = formulaEditing && !libraryOpen && suggestPrefix !== null && suggestions.length > 0;

  const readFreezeState = useCallback((): { rows: number; columns: number } | null => {
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    if (!sheet) return null;
    const rows = sheet.getFrozenRows();
    const columns = sheet.getFrozenColumns();
    return rows > 0 || columns > 0 ? { rows, columns } : null;
  }, []);

  const refreshTabs = useCallback(() => {
    const book = apiRef.current?.getActiveWorkbook();
    if (!book) return;
    const sheets = book.getSheets();
    setTabs(sheets.map((s) => ({ id: s.getSheetId(), name: s.getSheetName(), color: s.getTabColor() })));
    setActiveTab(book.getActiveSheet()?.getSheetId() ?? "");
    setFreezeInfo(readFreezeState());
    callbacksRef.current.onSheetCount(sheets.length);
  }, [readFreezeState]);

  const activeSheetName = useMemo(() => tabs.find((tab) => tab.id === activeTab)?.name ?? "", [activeTab, tabs]);

  const updateCharts = useCallback((next: ChartSpec[]) => {
    setCharts(next);
    saveCharts(chartKeyRef.current, next);
  }, []);

  const updateComments = useCallback((next: CellComment[]) => {
    setComments(next);
    saveComments(commentKeyRef.current, next);
    callbacksRef.current.onDirty();
  }, []);

  const updateImages = useCallback((next: SheetImage[]) => {
    setImages(next);
    saveImages(imageKeyRef.current, next);
    callbacksRef.current.onDirty();
  }, []);

  const addComment = useCallback((text: string) => {
    const sheetName = apiRef.current?.getActiveWorkbook()?.getActiveSheet()?.getSheetName();
    if (!sheetName) return;
    const comment: CellComment = {
      id: makeCommentId(),
      sheetName,
      row: activeRow,
      column: activeColumn,
      text: text.trim(),
      author: "本机用户",
      createdAt: Date.now(),
      resolved: false,
    };
    updateComments([...comments, comment]);
    callbacksRef.current.onInfo(`已在 ${addressOf(activeRow, activeColumn)} 添加批注`);
  }, [activeColumn, activeRow, comments, updateComments]);

  const patchComment = useCallback((id: string, patch: Partial<CellComment>) => {
    updateComments(comments.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, [comments, updateComments]);

  const deleteComment = useCallback((id: string) => {
    updateComments(comments.filter((item) => item.id !== id));
  }, [comments, updateComments]);

  const jumpComment = useCallback((comment: CellComment) => {
    const book = apiRef.current?.getActiveWorkbook();
    const sheet = book?.getSheetByName(comment.sheetName);
    if (!book || !sheet) return;
    book.setActiveSheet(sheet);
    const range = sheet.getRange(comment.row, comment.column, 1, 1);
    sheet.setActiveSelection(range);
    setActiveAddr(addressOf(comment.row, comment.column));
    setActiveRow(comment.row);
    setActiveColumn(comment.column);
  }, []);

  const placeImage = useCallback((dataUrl: string, fileName: string) => {
    const book = apiRef.current?.getActiveWorkbook();
    const sheetName = book?.getActiveSheet()?.getSheetName();
    if (!book || !sheetName) return false;
    const sheetCount = images.filter((item) => item.sheetName === sheetName).length;
    const grid = gridRef.current;
    const stepX = 300;
    const stepY = 200;
    const columns = Math.max(1, Math.floor(((grid?.clientWidth ?? 900) - 48) / stepX));
    const slotX = (sheetCount % columns) * stepX;
    const slotY = Math.floor(sheetCount / columns) * stepY;
    const image: SheetImage = {
      id: makeImageId(),
      sheetName,
      name: fileName || "图片",
      dataUrl,
      x: 24 + slotX,
      y: 24 + slotY,
      width: 280,
      height: 180,
      rotation: 0,
      locked: false,
      z: Math.max(0, ...images.map((item) => item.z ?? 0)) + 1,
    };
    updateImages([...images, image]);
    callbacksRef.current.onInfo(`已插入 ${image.name}`);
    return true;
  }, [images, updateImages]);

  /** 截图或复制的图片可以直接 Ctrl+V 放进当前工作表。 */
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const clipboard = event.clipboardData;
      if (!clipboard?.items) return;
      const item = Array.from(clipboard.items).find((entry) => entry.type.startsWith("image/"));
      const file = item?.getAsFile();
      if (!file) return;
      event.preventDefault();
      event.stopPropagation();
      if (file.size > 8 * 1024 * 1024) {
        callbacksRef.current.onError("剪贴板图片超过 8MB，暂不插入");
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== "string") return;
        const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, "");
        placeImage(reader.result, file.name || `剪贴板图片-${stamp}.png`);
      };
      reader.onerror = () => callbacksRef.current.onError("读取剪贴板图片失败");
      reader.readAsDataURL(file);
    };
    window.addEventListener("paste", onPaste, true);
    return () => window.removeEventListener("paste", onPaste, true);
  }, [placeImage]);

  const insertImage = useCallback(async () => {    try {
      const path = await openDialog({
        multiple: false,
        filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
      });
      if (!path || Array.isArray(path)) return;
      const bytes = await readFileBytes(path);
      if (bytes.length > 8 * 1024 * 1024) {
        callbacksRef.current.onError("图片超过 8MB，暂不插入");
        return;
      }
      const ext = path.split(".").pop()?.toLowerCase() ?? "png";
      const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : ext === "gif" ? "image/gif" : "image/png";
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const copy = new Uint8Array(bytes);
        const blob = new Blob([copy.buffer as ArrayBuffer], { type: mime });
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error ?? new Error("图片读取失败"));
        reader.readAsDataURL(blob);
      });
      placeImage(dataUrl, path.split(/[\\/]/).pop() ?? "图片");
    } catch (err) {
      callbacksRef.current.onError(err instanceof Error ? err.message : String(err));
    }
  }, [placeImage]);

  const moveImage = useCallback((id: string, x: number, y: number) => {
    updateImages(images.map((item) => (item.id === id ? { ...item, x, y } : item)));
  }, [images, updateImages]);

  const resizeImage = useCallback((id: string, width: number, height: number) => {
    updateImages(images.map((item) => (item.id === id ? { ...item, width, height } : item)));
  }, [images, updateImages]);

  const patchImage = useCallback((id: string, patch: Partial<SheetImage>) => {
    updateImages(images.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, [images, updateImages]);

  const raiseImage = useCallback((id: string) => {
    const top = Math.max(0, ...images.map((item) => item.z ?? 0));
    updateImages(images.map((item) => (item.id === id ? { ...item, z: top + 1 } : item)));
  }, [images, updateImages]);

  const deleteImage = useCallback((id: string) => {
    updateImages(images.filter((item) => item.id !== id));
  }, [images, updateImages]);

  const persistCf = useCallback(() => {
    const book = apiRef.current?.getActiveWorkbook();
    if (!book) return;
    const groups = book.getSheets().map((sheet) => ({
      sheetName: sheet.getSheetName(),
      rules: sheet.getConditionalFormattingRules(),
    }));
    saveCfRules(cfKeyRef.current, groups);
  }, []);

  const selectedDataRange = useCallback((): FRange | null => {
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    if (!sheet) return null;
    const active = sheet.getSelection()?.getActiveRange();
    if (!active) return null;
    if (active.getWidth() === 1 && active.getHeight() === 1) {
      const rows = Math.max(1, sheet.getLastRow() + 1);
      const cols = Math.max(1, sheet.getLastColumn() + 1);
      let endRow = rows - 1;
      // 单击单元格时自动扩到整表，但不要把末尾空行、合计行当成数据参与排序/筛选
      const tailStart = Math.max(0, endRow - 4);
      const tail = sheet.getRange(tailStart, 0, endRow - tailStart + 1, cols).getValues() as unknown[][];
      for (let index = tail.length - 1; index >= 0 && endRow > 0; index -= 1) {
        const texts = (tail[index] ?? []).map((cell) => toCellText(cell).trim()).filter(Boolean);
        const isBlank = texts.length === 0;
        const isTotal = texts.some((text) => /^(合计|总计|小计|total|subtotal)$/i.test(text));
        if (!isBlank && !isTotal) break;
        endRow -= 1;
      }
      return sheet.getRange(0, 0, endRow + 1, cols);
    }
    return active;
  }, []);

  const buildDataContext = useCallback((sheet: FWorksheet, range: FRange): DataContext => {
    const startRow = range.getRow();
    const startColumn = range.getColumn();
    const rowCount = range.getHeight();
    const columnCount = range.getWidth();
    let head: unknown[][] = [];
    try {
      head = sheet.getRange(startRow, startColumn, Math.min(2, rowCount), columnCount).getValues() as unknown[][];
    } catch {
      head = [];
    }
    const hasHeader = detectHeaderRow(head);
    const labels = hasHeader ? head[0] ?? [] : [];
    const columns = Array.from({ length: columnCount }, (_, offset) => {
      const index = startColumn + offset;
      const header = toCellText(labels[offset]).trim();
      const label = header === ""
        ? `${columnLabel(index)} 列`
        : `${columnLabel(index)} ${header}`;
      return { index, label };
    });
    const current = sheet.getSelection()?.getCurrentCell();
    const currentColumn = current?.startColumn ?? startColumn;
    return {
      rangeA1: range.getA1Notation(),
      currentColumn,
      currentLabel: columns.find((column) => column.index === currentColumn)?.label ?? `${columnLabel(currentColumn)} 列`,
      columns,
      rowCount,
    };
  }, []);

  const refreshDataContext = useCallback(() => {
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    const range = selectedDataRange();
    if (!sheet || !range) {
      setDataContext(EMPTY_DATA_CONTEXT);
      setFreezeInfo(null);
      return;
    }
    setDataContext(buildDataContext(sheet, range));
    setFreezeInfo(readFreezeState());
  }, [buildDataContext, readFreezeState, selectedDataRange]);

  const clearFilterInternal = useCallback((quiet: boolean) => {
    const scope = filterScopeRef.current;
    const sheet = scope ? apiRef.current?.getActiveWorkbook()?.getSheetBySheetId(scope.sheetId) : null;
    if (scope && sheet) {
      sheet.showRows(scope.startRow, Math.max(1, scope.endRow - scope.startRow + 1));
      sheet.setActiveSelection(sheet.getRange(scope.anchorRow, scope.anchorColumn, 1, 1));
      filterScopeRef.current = null;
    }
    setFilterInfo(null);
    if (!quiet) callbacksRef.current.onInfo("已清除筛选");
  }, []);

  useEffect(() => {
    apiRef.current?.toggleDarkMode(dark);
  }, [dark]);

  useEffect(() => {
    const key = chartStorageKey(docPath, name);
    chartKeyRef.current = key;
    cfKeyRef.current = cfStorageKey(docPath, name);
    printKeyRef.current = printStorageKey(docPath, name);
    commentKeyRef.current = commentStorageKey(docPath, name);
    imageKeyRef.current = imageStorageKey(docPath, name);
    styleKeyRef.current = styleStorageKey(docPath, name);
    setCharts(loadCharts(key));
    setComments(loadComments(commentKeyRef.current));
    setImages(loadImages(imageKeyRef.current));
    setNamedStyles(loadNamedStyles(styleKeyRef.current));
    setDefinedNames([]);
    setNameManagerOpen(false);
    setPrintSettings(loadPrintSettings(printKeyRef.current));
    setPrintOpen(false);
    setPrintPreview(null);
  }, [docKey, docPath, name]);

  const syncActiveCell = useCallback(() => {
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    const editing = editingRef.current || document.activeElement === inputRef.current;
    const cell = sheet?.getSelection()?.getCurrentCell();
    if (!sheet || !cell) {
      setActiveAddr("A1");
      setFormatState(DEFAULT_FORMAT);
      setCellToolState(EMPTY_CELL_TOOLS);
      setDataContext(EMPTY_DATA_CONTEXT);
      setFreezeInfo(null);
      setSelectionStats(null);
      if (!editing) setCellText("");
      return;
    }
    setActiveAddr(`${columnLetter(cell.startColumn)}${cell.startRow + 1}`);
    const active = sheet.getSelection()?.getActiveRange();
    if (active && (active.getHeight() > 1 || active.getWidth() > 1)) {
      const rows = active.getHeight();
      const columns = active.getWidth();
      if (rows * columns <= 20000) {
        try {
          const values = active.getValues() as unknown[][];
          const cellTextOf = (value: unknown) =>
            String(value ?? "")
              .replace(/\r?\n/g, " ")
              .replace(/\|/g, "\\|")
              .trim();
          const mdRows = values.map((row) => `| ${row.map(cellTextOf).join(" | ")} |`);
          if (mdRows.length > 0) {
            const divider = `| ${Array.from({ length: columns }, () => "---").join(" | ")} |`;
            setSelectionMd([mdRows[0], divider, ...mdRows.slice(1)].join("\n"));
          } else {
            setSelectionMd(null);
          }
          let filled = 0;
          let numbers = 0;
          let sum = 0;
          let max: number | null = null;
          let min: number | null = null;
          for (const row of values) {
            for (const value of row) {
              if (value === null || value === undefined || String(value).trim() === "") continue;
              filled += 1;
              const numeric = typeof value === "number"
                ? value
                : Number(String(value).replace(/[,\s]/g, ""));
              if (Number.isFinite(numeric)) {
                numbers += 1;
                sum += numeric;
                max = max === null ? numeric : Math.max(max, numeric);
                min = min === null ? numeric : Math.min(min, numeric);
              }
            }
          }
          setSelectionStats({
            rows,
            columns,
            filled,
            numbers,
            sum,
            average: numbers > 0 ? sum / numbers : null,
            max,
            min,
          });
        } catch {
          setSelectionStats(null);
        }
      } else {
        setSelectionStats(null);
      }
    } else {
      setSelectionStats(null);
    }
    setActiveRow(cell.startRow);
    setActiveColumn(cell.startColumn);
    setCellToolState(readCellToolState(sheet, cell.startRow, cell.startColumn));
    if (!editing) {
      const range = sheet.getRange(cell.startRow, cell.startColumn);
      const key = cellKey(sheet.getSheetId(), cell.startRow, cell.startColumn);
      const sidecar = formulaOriginalsRef.current.get(key);
      const formula = sidecar ?? range.getFormula();
      const value = range.getValue();
      setCellText(formula || (value === null || value === undefined ? "" : String(value)));
      setFormatState(readFormatState(range));
      setSuggestPrefix(null);
      setLibraryOpen(false);
    }
    refreshDataContext();
  }, [refreshDataContext]);

  const activateTab = (id: string) => {
    const book = apiRef.current?.getActiveWorkbook();
    const sheet = book?.getSheetBySheetId(id);
    if (!sheet) return;
    clearFilterInternal(true);
    sheet.activate();
    setActiveTab(id);
    window.setTimeout(() => {
      syncActiveCell();
      refreshTabs();
    }, 100);
  };

  const addSheet = () => {
    const book = apiRef.current?.getActiveWorkbook();
    if (!book) return;
    clearFilterInternal(true);
    const existing = new Set(book.getSheets().map((s) => s.getSheetName()));
    let n = book.getSheets().length + 1;
    while (existing.has(`Sheet${n}`)) n += 1;
    const sheet = book.create(`Sheet${n}`, 100, 20);
    sheet.activate();
    callbacksRef.current.onDirty();
    window.setTimeout(() => {
      syncActiveCell();
      refreshTabs();
    }, 120);
  };

  const openPivot = useCallback(() => {
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    const range = selectedDataRange();
    if (!sheet || !range) {
      callbacksRef.current.onError("请先选中要汇总的数据区域。");
      return false;
    }
    try {
      const values = range.getValues() as unknown[][];
      setPivotSource({
        rangeA1: range.getA1Notation(),
        values,
        hasHeader: detectHeaderRow(values.slice(0, 2)),
      });
      setPivotOpen(true);
      return true;
    } catch (reason) {
      callbacksRef.current.onError(String(reason));
      return false;
    }
  }, [selectedDataRange]);

  const splitColumns = useCallback(
    (delimiter: string, keepOriginal = false) => {
      const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
      if (!sheet) {
        callbacksRef.current.onError("表格尚未准备好。");
        return false;
      }
      const range = selectedDataRange();
      if (!range) {
        callbacksRef.current.onError("请先选中要分列的那一列。");
        return false;
      }
      let values: unknown[][] = [];
      try {
        values = range.getValues() as unknown[][];
      } catch (reason) {
        callbacksRef.current.onError(String(reason));
        return false;
      }
      if (!values.length) {
        callbacksRef.current.onError("选区里没有内容。");
        return false;
      }
      if (values[0].length > 1) {
        callbacksRef.current.onError("分列按单列处理，请只选一列。");
        return false;
      }
      const candidates = [",", "，", "\t", ";", "；", "|", " "];
      let delim = delimiter;
      if (!delim) {
        const score = new Map<string, number>(candidates.map((item) => [item, 0]));
        for (const row of values) {
          const text = String(row[0] ?? "");
          if (!text) continue;
          for (const item of candidates) {
            score.set(item, (score.get(item) ?? 0) + text.split(item).length - 1);
          }
        }
        const punctuation = candidates.filter((item) => item !== " ");
        const bestPunct = punctuation.reduce(
          (best, item) => ((score.get(item) ?? 0) > (score.get(best) ?? 0) ? item : best),
          punctuation[0],
        );
        const punctHits = score.get(bestPunct) ?? 0;
        const spaceHits = score.get(" ") ?? 0;
        delim = punctHits > 0 ? bestPunct : spaceHits > 0 ? " " : "";
      }
      if (!delim) {
        callbacksRef.current.onError("没认出分隔符，请在「分列」里手动选一个。");
        return false;
      }
      const matrix = values.map((row) => String(row[0] ?? "").split(delim).map((part) => part.trim()));
      while (matrix.length > 0 && matrix[matrix.length - 1].every((part) => part === "")) {
        matrix.pop();
      }
      if (!matrix.length) {
        callbacksRef.current.onError("选区里没有可拆的内容。");
        return false;
      }
      const columns = Math.min(12, Math.max(...matrix.map((row) => row.length)));
      if (columns < 2) {
        callbacksRef.current.onError(`这一列里没有找到「${delim}」，没有可拆的内容。`);
        return false;
      }
      const padded = matrix.map((row) => {
        const out = row.slice(0, columns);
        while (out.length < columns) out.push("");
        return out;
      });
      const startRow = range.getRow();
      const startColumn = range.getColumn() + (keepOriginal ? 1 : 0);
      try {
        sheet.getRange(startRow, startColumn, padded.length, columns).setValues(padded as unknown as object[][]);
      } catch (reason) {
        callbacksRef.current.onError(String(reason));
        return false;
      }
      callbacksRef.current.onDirty();
      const label = delim === "\t" ? "Tab" : delim === " " ? "空格" : `「${delim}」`;
      callbacksRef.current.onInfo(
        `已按${label}分列：${padded.length} 行 × ${columns} 列${keepOriginal ? "（原列保留）" : ""}`,
      );
      refreshDataContext();
      return true;
    },
    [refreshDataContext, selectedDataRange],
  );

  const applyPivot = useCallback(
    (spec: PivotSpec): string | null => {
      const book = apiRef.current?.getActiveWorkbook();
      if (!book || !pivotSource) return "表格尚未准备好。";
      const result = buildPivot(pivotSource.values, spec);
      if (result.sourceRows === 0) return "当前区域没有可汇总的数据行。";
      if (result.rows.length === 0) return "没有可用的行分组。";

      clearFilterInternal(true);
      const existing = new Set(book.getSheets().map((sheet) => sheet.getSheetName()));
      let index = 1;
      while (existing.has(`透视${index}`)) index += 1;
      const outputName = `透视${index}`;
      const output = book.create(outputName, Math.max(40, result.matrix.length + 4), Math.max(10, result.matrix[0].length));
      const columns = Math.max(2, ...result.matrix.map((row) => row.length));
      output.getRange(0, 0, result.matrix.length, columns).setValues(result.matrix as unknown as object[][]);
      const title = output.getRange(0, 0, 1, columns);
      title.setFontWeight("bold");
      title.setFontSize(16);
      title.setFontColor("#14532d");
      const meta = output.getRange(1, 0, 1, columns);
      meta.setFontSize(11);
      meta.setFontColor("#6b7280");
      const head = output.getRange(2, 0, 1, columns);
      head.setFontWeight("bold");
      head.setBackgroundColor("#e7f3ec");
      head.setFontColor("#14532d");
      const body = output.getRange(3, 0, Math.max(1, result.rows.length), columns);
      body.setHorizontalAlignment(result.columnKeys.length > 0 ? "center" : "normal");
      const total = output.getRange(result.matrix.length - 1, 0, 1, columns);
      total.setFontWeight("bold");
      total.setBackgroundColor("#f3f7f5");
      for (let columnIndex = 0; columnIndex < columns; columnIndex += 1) {
        output.setColumnWidth(columnIndex, columnIndex === 0 ? 180 : 118);
      }
      output.activate();
      callbacksRef.current.onDirty();
      callbacksRef.current.onInfo(
        `已生成 ${outputName}：${PIVOT_AGGREGATE_LABEL[spec.aggregate]} · ${result.sourceRows} 行`,
      );
      setPivotOpen(false);
      window.setTimeout(() => {
        syncActiveCell();
        refreshTabs();
        refreshDataContext();
      }, 120);
      return null;
    },
    [clearFilterInternal, pivotSource, refreshDataContext, refreshTabs, syncActiveCell],
  );

  const activeRange = useCallback((): FRange | null => {
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    return sheet?.getSelection()?.getActiveRange() ?? null;
  }, []);

  const applyFormat = useCallback(
    (command: FormatCommand) => {
      const range = activeRange();
      if (!range) return;
      try {
        switch (command.type) {
          case "bold":
            range.setFontWeight(formatState.bold ? null : "bold");
            break;
          case "italic":
            range.setFontStyle(formatState.italic ? null : "italic");
            break;
          case "underline":
            range.setFontLine(formatState.underline ? null : "underline");
            break;
          case "fontFamily":
            range.setFontFamily(command.value || null);
            break;
          case "fontSize":
            range.setFontSize(command.value);
            break;
          case "fontColor":
            range.setFontColor(command.value);
            break;
          case "fill":
            range.setBackgroundColor(command.value || "#ffffff");
            break;
          case "align":
            range.setHorizontalAlignment(command.value === "right" ? "normal" : command.value);
            break;
          case "border": {
            const api = apiRef.current;
            if (!api) break;
            const borderType =
              command.value === "outside"
                ? api.Enum.BorderType.OUTSIDE
                : command.value === "all"
                  ? api.Enum.BorderType.ALL
                  : command.value === "horizontal"
                    ? api.Enum.BorderType.HORIZONTAL
                    : command.value === "vertical"
                      ? api.Enum.BorderType.VERTICAL
                      : command.value === "top"
                        ? api.Enum.BorderType.TOP
                        : command.value === "bottom"
                          ? api.Enum.BorderType.BOTTOM
                          : command.value === "left"
                            ? api.Enum.BorderType.LEFT
                            : command.value === "right"
                              ? api.Enum.BorderType.RIGHT
                              : api.Enum.BorderType.NONE;
            const lineStyle =
              command.style === "medium"
                ? api.Enum.BorderStyleTypes.MEDIUM
                : command.style === "thick"
                  ? api.Enum.BorderStyleTypes.THICK
                  : command.style === "double"
                    ? api.Enum.BorderStyleTypes.DOUBLE
                    : api.Enum.BorderStyleTypes.THIN;
            range.setBorder(borderType, lineStyle, "#b9cdc2");
            break;
          }
          case "numberFormat":
            range.setNumberFormat(command.value);
            break;
          default:
            break;
        }
        callbacksRef.current.onDirty();
        window.setTimeout(() => {
          const current = activeRange();
          if (current) setFormatState(readFormatState(current));
        }, 60);
      } catch (err) {
        callbacksRef.current.onError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeRange, formatState.bold, formatState.italic, formatState.underline],
  );

  const updateNamedStyles = useCallback((next: NamedCellStyle[]) => {
    setNamedStyles(next);
    saveNamedStyles(styleKeyRef.current, next);
  }, []);

  /**
   * 一次套用 / 一次格式刷合并为一条撤销记录：
   * 所有格式 setter 在同一个 `beginUndoRedoGroup` 作用域内执行，
   * 撤销服务把这些命令产生的撤销 / 重做变更归并到同一个分组项里，
   * 用户按一次 Ctrl+Z 即可回退整次套用，重做一次完整恢复。
   */
  const applySnapshotToRange = useCallback((range: FRange, snapshot: NamedStyleSnapshot) => {
    const unitId = apiRef.current?.getActiveWorkbook()?.getId() ?? "";
    let closeGroup: (() => void) | null = null;
    try {
      const injector = univerRef.current?.__getInjector?.();
      const undoRedo = resolveUndoRedoService(injector);
      if (undoRedo && unitId) {
        const disposable = undoRedo.beginUndoRedoGroup(unitId, `soroban-style-${Date.now()}-${Math.random()}`, "append");
        closeGroup = () => disposable?.dispose();
      }
      applySnapshot(range as unknown as Parameters<typeof applySnapshot>[0], snapshot);
      const api = apiRef.current;
      if (api && snapshot.border !== "mixed") {
        const type = snapshot.border === "all" ? api.Enum.BorderType.ALL : api.Enum.BorderType.NONE;
        range.setBorder(type, api.Enum.BorderStyleTypes.THIN, snapshot.borderColor || "#b9cdc2");
      }
    } finally {
      closeGroup?.();
    }
  }, []);

  const saveStyleFromSelection = useCallback(
    (rawName: string): { ok: boolean; message: string } => {
      const range = activeRange();
      if (!range) return { ok: false, message: "请先选中带格式的区域" };
      const existing = namedStyles.map((item) => item.name);
      const check = validateStyleName(rawName, existing);
      if (!check.ok) return { ok: false, message: check.message };
      const snapshot = captureSnapshot(range as unknown as Parameters<typeof captureSnapshot>[0]);
      const next: NamedCellStyle = { id: makeStyleId(), name: check.trimmed, style: snapshot };
      updateNamedStyles([...namedStyles, next]);
      callbacksRef.current.onDirty();
      callbacksRef.current.onInfo(`已保存样式「${check.trimmed}」`);
      return { ok: true, message: `已保存样式「${check.trimmed}」` };
    },
    [activeRange, namedStyles, updateNamedStyles],
  );

  const applyStyleById = useCallback(
    (id: string): { ok: boolean; message: string } => {
      const range = activeRange();
      const target = namedStyles.find((item) => item.id === id);
      if (!range) return { ok: false, message: "请先选择要套用的区域" };
      if (!target) return { ok: false, message: "样式不存在" };
      applySnapshotToRange(range, target.style);
      callbacksRef.current.onDirty();
      callbacksRef.current.onInfo(`已套用样式「${target.name}」`);
      return { ok: true, message: `已套用样式「${target.name}」` };
    },
    [activeRange, namedStyles, applySnapshotToRange],
  );

  const renameStyleById = useCallback(
    (id: string, rawName: string): { ok: boolean; message: string } => {
      const target = namedStyles.find((item) => item.id === id);
      if (!target) return { ok: false, message: "样式不存在" };
      const existing = namedStyles.filter((item) => item.id !== id).map((item) => item.name);
      const check = validateStyleName(rawName, existing);
      if (!check.ok) return { ok: false, message: check.message };
      updateNamedStyles(namedStyles.map((item) => (item.id === id ? { ...item, name: check.trimmed } : item)));
      callbacksRef.current.onDirty();
      return { ok: true, message: `已改名为「${check.trimmed}」` };
    },
    [namedStyles, updateNamedStyles],
  );

  const deleteStyleById = useCallback(
    (id: string): { ok: boolean; message: string } => {
      const target = namedStyles.find((item) => item.id === id);
      if (!target) return { ok: false, message: "样式不存在" };
      if (target.builtin) return { ok: false, message: "内置样式不可删除" };
      updateNamedStyles(namedStyles.filter((item) => item.id !== id));
      callbacksRef.current.onDirty();
      return { ok: true, message: `已删除样式「${target.name}」` };
    },
    [namedStyles, updateNamedStyles],
  );

  /** 走 FWorkbook 门面的名称命令（SetDefinedNameCommand），由引擎标记依赖脏并重算。 */
  type DnFacade = {
    insertDefinedName: (name: string, ref: string) => void;
    deleteDefinedName: (name: string) => boolean;
  };
  const dnFacade = (): DnFacade | null =>
    (apiRef.current?.getActiveWorkbook() as unknown as DnFacade | null) ?? null;

  const pushDefinedNameToEngine = useCallback((entry: DefinedNameEntry) => {
    dnFacade()?.insertDefinedName(entry.name, entry.formulaOrRefString);
  }, []);

  const removeDefinedNameFromEngine = useCallback((name: string) => {
    dnFacade()?.deleteDefinedName(name);
  }, []);

  const recalcFormulas = useCallback(() => {
    try {
      apiRef.current?.getFormula().executeCalculation();
    } catch {
      /* 公式引擎拒绝时交给下一轮输入触发 */
    }
  }, []);

  const cellKey = (sheetId: string, row: number, column: number) => `${sheetId}!${row}!${column}`;

  const recordSidecarMutation = (key: string, prev: string | null) => {
    sidecarUndoStackRef.current.push({ key, before: prev });
    sidecarRedoStackRef.current = [];
  };
  /** 兜底：引擎单元格既无公式也无值时，对应侧记条目一并清除。 */
  const reconcileSidecar = () => {
    const book = apiRef.current?.getActiveWorkbook();
    if (!book) return;
    for (const [key] of [...formulaOriginalsRef.current.entries()]) {
      const parts = key.split("!");
      if (parts.length !== 3) continue;
      const [sid, r, c] = parts;
      const sh = book.getSheetBySheetId(sid);
      if (!sh) continue;
      const range = sh.getRange(Number(r), Number(c));
      const v = range.getValue();
      const f = range.getFormula();
      if ((v === null || v === undefined) && !f) formulaOriginalsRef.current.delete(key);
    }
  };
  const applySidecarUndo = () => {
    const entry = sidecarUndoStackRef.current.pop();
    if (!entry) return;
    const current = formulaOriginalsRef.current.get(entry.key) ?? null;
    sidecarRedoStackRef.current.push({ key: entry.key, before: current });
    if (entry.before === null) formulaOriginalsRef.current.delete(entry.key);
    else formulaOriginalsRef.current.set(entry.key, entry.before);
  };
  const applySidecarRedo = () => {
    const entry = sidecarRedoStackRef.current.pop();
    if (!entry) return;
    const current = formulaOriginalsRef.current.get(entry.key) ?? null;
    sidecarUndoStackRef.current.push({ key: entry.key, before: current });
    if (entry.before === null) formulaOriginalsRef.current.delete(entry.key);
    else formulaOriginalsRef.current.set(entry.key, entry.before);
  };

  /**
   * 提交公式：先把名称递归展开为真实引用再写入引擎；侧记原始（含名称）公式用于显示与重提。
   * 循环引用固定写 `#CIRC!`；删除名称后的公式由删除流程固定写 `#NAME?`。
   */
  const submitFormulaCell = useCallback(
    (row: number, column: number, original: string, names: DefinedNameEntry[]) => {
      const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
      if (!sheet) return;
      const range = sheet.getRange(row, column);
      const key = cellKey(sheet.getSheetId(), row, column);
      formulaErrorsRef.current.delete(key);
      recordSidecarMutation(key, formulaOriginalsRef.current.get(key) ?? null);
      const expanded = expandNamesInFormula(original, names);
      if (expanded.circular) {
        formulaOriginalsRef.current.set(key, original);
        range.setValue("#CIRC!");
        return;
      }
      const engineFormula = expanded.formula;
      // 无论是否命中名称，侧记都保留原始公式；快照序列化统一从侧记回贴 `.f`。
      formulaOriginalsRef.current.set(key, original);
      range.setValue(engineFormula);
    },
    [],
  );

  /** 重命名后按侧记把旧名替换为新名并重新提交。 */
  const resubmitAfterRename = useCallback(
    (oldName: string, newName: string, nextNames: DefinedNameEntry[]) => {
      const originals = formulaOriginalsRef.current;
      for (const [key, original] of [...originals.entries()]) {
        if (!formulaReferencesName(original, oldName)) continue;
        const nextOriginal = replaceNameInFormula(original, oldName, newName);
        originals.set(key, nextOriginal);
        const [sheetId, r, c] = key.split("!");
        const sheet = apiRef.current?.getActiveWorkbook()?.getSheets().find((s) => s.getSheetId() === sheetId);
        if (!sheet) continue;
        const row = Number(r);
        const col = Number(c);
        const expanded = expandNamesInFormula(nextOriginal, nextNames);
        const target = sheet.getRange(row, col);
        if (expanded.circular) target.setValue("#CIRC!");
        else target.setValue(expanded.formula);
      }
    },
    [],
  );

  /** 删除名称后，引用它的公式保留原令牌，结果固定为 `#NAME?`。 */
  const markDeletedNameCells = useCallback((name: string) => {
    const originals = formulaOriginalsRef.current;
    for (const [key, original] of [...originals.entries()]) {
      if (!formulaReferencesName(original, name)) continue;
      formulaErrorsRef.current.set(key, "#NAME?");
      const [sheetId, r, c] = key.split("!");
      const sheet = apiRef.current?.getActiveWorkbook()?.getSheets().find((s) => s.getSheetId() === sheetId);
      if (!sheet) continue;
      sheet.getRange(Number(r), Number(c)).setValue("#NAME?");
    }
  }, []);

  const saveDefinedName = useCallback(
    (rawName: string, rawRef: string): { ok: boolean; message: string } => {
      const existing = definedNames.map((item) => item.name);
      const nameCheck = validateDefinedNameName(rawName, existing);
      if (!nameCheck.ok) return { ok: false, message: nameCheck.message };
      const refCheck = validateDefinedNameRef(rawRef);
      if (!refCheck.ok) return { ok: false, message: refCheck.message };
      const entry: DefinedNameEntry = {
        id: makeDefinedNameId(),
        name: nameCheck.trimmed,
        formulaOrRefString: refCheck.ref,
      };
      pushDefinedNameToEngine(entry);
      setDefinedNames((prev) => [...prev, entry]);
      recalcFormulas();
      callbacksRef.current.onDirty();
      callbacksRef.current.onInfo(`已定义名称「${nameCheck.trimmed}」`);
      return { ok: true, message: `已定义名称「${nameCheck.trimmed}」` };
    },
    [definedNames, pushDefinedNameToEngine, recalcFormulas],
  );

  const renameDefinedNameById = useCallback(
    (id: string, rawName: string): { ok: boolean; message: string } => {
      const target = definedNames.find((item) => item.id === id);
      if (!target) return { ok: false, message: "名称不存在" };
      const existing = definedNames.filter((item) => item.id !== id).map((item) => item.name);
      const nameCheck = validateDefinedNameName(rawName, existing);
      if (!nameCheck.ok) return { ok: false, message: nameCheck.message };
      removeDefinedNameFromEngine(target.name);
      const next: DefinedNameEntry = { ...target, name: nameCheck.trimmed };
      pushDefinedNameToEngine(next);
      const nextNames = definedNames.map((item) => (item.id === id ? next : item));
      setDefinedNames(nextNames);
      resubmitAfterRename(target.name, next.name, nextNames);
      recalcFormulas();
      callbacksRef.current.onDirty();
      return { ok: true, message: `已改名为「${nameCheck.trimmed}」` };
    },
    [definedNames, pushDefinedNameToEngine, resubmitAfterRename, recalcFormulas],
  );

  const deleteDefinedNameById = useCallback(
    (id: string): { ok: boolean; message: string } => {
      const target = definedNames.find((item) => item.id === id);
      if (!target) return { ok: false, message: "名称不存在" };
      markDeletedNameCells(target.name);
      removeDefinedNameFromEngine(target.name);
      setDefinedNames((prev) => prev.filter((item) => item.id !== id));
      recalcFormulas();
      callbacksRef.current.onDirty();
      return { ok: true, message: `已删除名称「${target.name}」` };
    },
    [definedNames, removeDefinedNameFromEngine, markDeletedNameCells, recalcFormulas],
  );

  const setCellValue = useCallback(
    (row: number, column: number, text: string) => {
      const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
      if (!sheet) return;
      const range = sheet.getRange(row, column);
      const trimmed = text.trim();
      if (trimmed === "") range.setValue({ v: null, f: null, p: null });
      else if (trimmed.startsWith("=")) submitFormulaCell(row, column, trimmed, definedNames);
      else if (/^-?\d+(\.\d+)?$/.test(trimmed)) range.setValue(Number(trimmed));
      else range.setValue(text);
      recalcFormulas();
      callbacksRef.current.onDirty();
      window.setTimeout(() => syncActiveCell(), 200);
    },
    [definedNames, submitFormulaCell, recalcFormulas, syncActiveCell],
  );

  const setBrushBoth = useCallback((mode: BrushMode) => {
    brushModeRef.current = mode;
    setBrushMode(mode);
  }, []);

  const cancelBrush = useCallback(() => {
    brushSnapshotRef.current = null;
    brushSourceRef.current = "";
    setBrushBoth("off");
  }, [setBrushBoth]);

  const armBrush = useCallback(
    (mode: "single" | "locked"): { ok: boolean; message: string } => {
      const range = activeRange();
      if (!range) return { ok: false, message: "请先选中格式源区域" };
      brushSnapshotRef.current = captureSnapshot(range as unknown as Parameters<typeof captureSnapshot>[0]);
      brushSourceRef.current = range.getA1Notation();
      setBrushBoth(mode);
      callbacksRef.current.onInfo(
        mode === "locked" ? "格式刷连续锁定：点击多个区域套用，Esc 退出" : "格式刷单次：点击目标区域套用",
      );
      return { ok: true, message: "" };
    },
    [activeRange, setBrushBoth],
  );

  const applyBrushToRange = useCallback(
    (range: FRange) => {
      const snapshot = brushSnapshotRef.current;
      if (!snapshot) return;
      applySnapshotToRange(range, snapshot);
      callbacksRef.current.onDirty();
    },
    [applySnapshotToRange],
  );

  const applyBrushAtActive = useCallback(() => {
    if (brushModeRef.current === "off" || !brushSnapshotRef.current) return;
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    const active = sheet?.getSelection()?.getActiveRange();
    const a1 = active?.getA1Notation() ?? "";
    if (!active || !a1 || a1 === brushSourceRef.current) return;
    applyBrushToRange(active);
    if (brushModeRef.current === "single") cancelBrush();
  }, [applyBrushToRange, cancelBrush]);

  const applyCellTool = useCallback(
    (action: CellToolAction) => {
      const range = activeRange();
      const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
      const api = apiRef.current;
      if (!range || !sheet || !api) return;
      const row = range.getRow();
      const column = range.getColumn();
      const rows = Math.max(1, range.getHeight());
      const columns = Math.max(1, range.getWidth());
      const label: Record<string, string> = {
        "row-above": "已在选区上方插入行",
        "row-below": "已在选区下方插入行",
        "row-delete": "已删除选区行",
        "row-hide": "已隐藏选区行",
        "row-show": "已显示选区行",
        "col-left": "已在选区左侧插入列",
        "col-right": "已在选区右侧插入列",
        "col-delete": "已删除选区列",
        "col-hide": "已隐藏选区列",
        "col-show": "已显示选区列",
      };
      try {
        if (action.type === "merge") {
          if (action.mode === "unmerge") {
            const merge = sheet.getCellMergeData(row, column);
            (merge ?? range).breakApart();
          } else {
            if (rows < 2 && columns < 2) throw new Error("请先选中两个以上单元格再合并");
            range.merge({ defaultMerge: true, isForceMerge: true });
            if (action.mode === "center") {
              sheet
                .getRange(row, column, rows, columns)
                .setHorizontalAlignment("center")
                .setVerticalAlignment("middle")
                .setWrapStrategy(WrapStrategy.WRAP);
            }
          }
        } else if (action.type === "border") {
          const borderType =
            action.value === "outside"
              ? api.Enum.BorderType.OUTSIDE
              : action.value === "all"
                ? api.Enum.BorderType.ALL
                : action.value === "horizontal"
                  ? api.Enum.BorderType.HORIZONTAL
                  : action.value === "vertical"
                    ? api.Enum.BorderType.VERTICAL
                    : action.value === "top"
                      ? api.Enum.BorderType.TOP
                      : action.value === "bottom"
                        ? api.Enum.BorderType.BOTTOM
                        : action.value === "left"
                          ? api.Enum.BorderType.LEFT
                          : action.value === "right"
                            ? api.Enum.BorderType.RIGHT
                            : api.Enum.BorderType.NONE;
          const lineStyle =
            action.style === "medium"
              ? api.Enum.BorderStyleTypes.MEDIUM
              : action.style === "thick"
                ? api.Enum.BorderStyleTypes.THICK
                : action.style === "double"
                  ? api.Enum.BorderStyleTypes.DOUBLE
                  : api.Enum.BorderStyleTypes.THIN;
          range.setBorder(borderType, lineStyle, "#8fb3a2");
        } else if (action.type === "wrap") {
          range.setWrapStrategy(action.value ? WrapStrategy.WRAP : WrapStrategy.OVERFLOW);
          if (action.value) fitWrappedRows(sheet, range);
        } else if (action.type === "vertical") {
          range.setVerticalAlignment(action.value);
        } else {
          switch (action.value) {
            case "row-above":
              sheet.insertRowsBefore(row, rows);
              break;
            case "row-below":
              sheet.insertRowsAfter(row + rows - 1, rows);
              break;
            case "row-delete":
              sheet.deleteRows(row, rows);
              break;
            case "row-hide":
              sheet.hideRows(row, rows);
              break;
            case "row-show":
              sheet.showRows(row, rows);
              break;
            case "col-left":
              sheet.insertColumnsBefore(column, columns);
              break;
            case "col-right":
              sheet.insertColumnsAfter(column + columns - 1, columns);
              break;
            case "col-delete":
              sheet.deleteColumns(column, columns);
              break;
            case "col-hide":
              sheet.hideColumns(column, columns);
              break;
            case "col-show":
              sheet.showColumns(column, columns);
              break;
            default:
              break;
          }
        }
        callbacksRef.current.onDirty();
        if (action.type === "merge") {
          callbacksRef.current.onInfo(
            action.mode === "unmerge" ? "已取消合并单元格" : action.mode === "center" ? "已合并并居中" : "已合并单元格",
          );
        } else if (action.type === "border") {
          callbacksRef.current.onInfo(action.value === "none" ? "已清除选区边框" : "已应用选区边框");
        } else if (action.type === "wrap") {
          callbacksRef.current.onInfo(action.value ? "已开启自动换行" : "已关闭自动换行");
        } else if (action.type === "vertical") {
          callbacksRef.current.onInfo(
            action.value === "top" ? "已顶端对齐" : action.value === "bottom" ? "已底端对齐" : "已垂直居中",
          );
        } else {
          callbacksRef.current.onInfo(label[action.value] ?? "已修改表格结构");
        }
        window.setTimeout(() => {
          syncActiveCell();
          refreshDataContext();
          refreshTabs();
        }, 100);
      } catch (err) {
        callbacksRef.current.onError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeRange, refreshDataContext, refreshTabs, syncActiveCell],
  );

  const readValidationSummary = useCallback((): ValidationSummary => {
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    const range = sheet?.getSelection()?.getCurrentCell();
    if (!sheet || !range) return { count: 0, current: null };
    const rule = sheet.getRange(range.startRow, range.startColumn).getDataValidation();
    return {
      count: sheet.getDataValidations().length,
      current: rule ? summarizeValidationRule(rule) : null,
    };
  }, []);

  const openValidation = useCallback(() => {
    setValidationSummary(readValidationSummary());
    setValidationOpen(true);
    setCellToolsOpen(false);
    setLibraryOpen(false);
  }, [readValidationSummary]);

  const applyValidation = useCallback(
    (draft: ValidationDraft): { ok: boolean; message: string } => {
      const api = apiRef.current;
      const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
      const range = activeRange();
      if (!api || !sheet || !range) return { ok: false, message: "请先在工作表中选择区域" };
      const a1 = range.getA1Notation().replaceAll("$", "");
      try {
        const builder = api.newDataValidation();
        if (draft.kind === "list") {
          if (draft.source === "range") {
            const ref = draft.range.trim().replaceAll("$", "");
            if (!ref) return { ok: false, message: "请输入引用区域，例如 K2:K9" };
            let source: FRange;
            try {
              source = sheet.getRange(ref);
            } catch {
              return { ok: false, message: `引用区域无效：${ref}` };
            }
            if (source.getWidth() * source.getHeight() > 100) {
              return { ok: false, message: "引用区域最多 100 个单元格" };
            }
            if (source.getWidth() > 1 && source.getHeight() > 1) {
              return { ok: false, message: "请引用单行或单列区域" };
            }
            builder.requireValueInRange(source, false, true);
          } else {
            const values = draft.values
              .split(/[,，\n]/)
              .map((item) => item.trim())
              .filter(Boolean)
              .filter((item, index, list) => list.indexOf(item) === index);
            if (values.length === 0) return { ok: false, message: "请至少输入一个选项" };
            if (values.length > 100) return { ok: false, message: "下拉选项最多 100 项" };
            builder.requireValueInList(values, false, true);
          }
        } else if (draft.kind === "between") {
          const min = Number(draft.min);
          const max = Number(draft.max);
          if (!draft.min.trim() || !draft.max.trim() || !Number.isFinite(min) || !Number.isFinite(max)) {
            return { ok: false, message: "请输入有效的最小值和最大值" };
          }
          if (min > max) return { ok: false, message: "最小值不能大于最大值" };
          builder.requireNumberBetween(min, max, draft.integer);
        } else {
          const num = Number(draft.num);
          if (!draft.num.trim() || !Number.isFinite(num)) return { ok: false, message: "请输入有效数值" };
          if (draft.kind === "greater") builder.requireNumberGreaterThan(num, draft.integer);
          else if (draft.kind === "less") builder.requireNumberLessThan(num, draft.integer);
          else builder.requireNumberEqualTo(num, draft.integer);
        }
        const message =
          draft.message.trim() ||
          (draft.kind === "list" ? "请从下拉列表中选择一个选项" : "输入值不符合此单元格的验证规则");
        const rule = builder
          .setAllowBlank(draft.allowBlank)
          .setOptions({
            showErrorMessage: true,
            error: message,
          })
          .build();
        range.setDataValidation(rule);
        callbacksRef.current.onDirty();
        callbacksRef.current.onInfo(`已为 ${a1} 设置数据验证`);
        setValidationSummary(readValidationSummary());
        return { ok: true, message: `已应用：${a1}` };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    },
    [activeRange, readValidationSummary],
  );

  const clearValidation = useCallback((): { ok: boolean; message: string } => {
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    const range = activeRange();
    if (!sheet || !range) return { ok: false, message: "请先在工作表中选择区域" };
    const a1 = range.getA1Notation().replaceAll("$", "");
    try {
      range.setDataValidation(null);
      callbacksRef.current.onDirty();
      callbacksRef.current.onInfo(`已清除 ${a1} 的数据验证`);
      setValidationSummary(readValidationSummary());
      return { ok: true, message: `已清除：${a1}` };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }, [activeRange, readValidationSummary]);

  const applyConditional = useCallback(
    (kind: "scale" | "bar" | "icons" | "formula" | "clear", formula?: string) => {
      const range = activeRange();
      const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
      if (!range || !sheet) return;
      try {
        if (kind === "clear") {
          const target = range.getRange();
          const overlaps = (item: { startRow: number; endRow: number; startColumn: number; endColumn: number }) =>
            item.startRow <= target.endRow &&
            item.endRow >= target.startRow &&
            item.startColumn <= target.endColumn &&
            item.endColumn >= target.startColumn;
          sheet
            .getConditionalFormattingRules()
            .filter((rule) => rule.ranges.some(overlaps))
            .forEach((rule) => sheet.deleteConditionalFormattingRule(rule.cfId));
        } else {
          const builder = sheet.newConditionalFormattingRule();
          if (kind === "scale") {
            builder
              .setColorScale([
                { index: 0, color: "#eafaf3", value: { type: CFValueType.min } },
                { index: 1, color: "#5ee0a8", value: { type: CFValueType.percent, value: 50 } },
                { index: 2, color: "#0b7f59", value: { type: CFValueType.max } },
              ])
              .setRanges([range.getRange()]);
          } else if (kind === "bar") {
            builder
              .setDataBar({
                min: { type: CFValueType.min },
                max: { type: CFValueType.max },
                isGradient: true,
                positiveColor: "#0e9f6e",
                nativeColor: "#d24a3a",
                isShowValue: true,
              })
              .setRanges([range.getRange()]);
          } else if (kind === "icons") {
            builder
              .setIconSet({
                iconConfigs: [
                  {
                    iconType: IIconSetType.threeTrafficLights1,
                    iconId: "0",
                    operator: CFNumberOperator.greaterThan,
                    value: { type: CFValueType.percent, value: 67 },
                  },
                  {
                    iconType: IIconSetType.threeTrafficLights1,
                    iconId: "1",
                    operator: CFNumberOperator.greaterThan,
                    value: { type: CFValueType.percent, value: 33 },
                  },
                  {
                    iconType: IIconSetType.threeTrafficLights1,
                    iconId: "2",
                    operator: CFNumberOperator.lessThanOrEqual,
                    value: { type: CFValueType.percent, value: 33 },
                  },
                ],
                isShowValue: true,
              })
              .setRanges([range.getRange()]);
          } else {
            const expression = (formula ?? "").trim();
            if (!expression.startsWith("=")) {
              callbacksRef.current.onError("公式规则要以 = 开头，例如 =A1>0");
              return;
            }
            builder
              .whenFormulaSatisfied(expression)
              .setBackground("#fff1b8")
              .setBold(true)
              .setRanges([range.getRange()]);
          }
          sheet.addConditionalFormattingRule(builder.build());
        }
        persistCf();
        callbacksRef.current.onDirty();
      } catch (err) {
        callbacksRef.current.onError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeRange, persistCf],
  );

  const chartDataFor = useCallback((rangeText: string): ChartData => {
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    const parsed = parseA1Range(rangeText);
    if (!sheet || !parsed) return EMPTY_CHART_DATA;
    try {
      const values = sheet
        .getRange(
          parsed.startRow,
          parsed.startColumn,
          parsed.endRow - parsed.startRow + 1,
          parsed.endColumn - parsed.startColumn + 1,
        )
        .getValues();
      return normalizeChartData(values as unknown[][]);
    } catch {
      return EMPTY_CHART_DATA;
    }
  }, []);

  const openChart = useCallback(() => {
    const range = activeRange();
    if (range) setChartRange(range.getA1Notation());
    setChartTitle(`${CHART_TYPE_LABEL[chartType]} · ${activeSheetName || "Sheet"}`);
    setChartTitleTouched(false);
    setChartError("");
    setChartOpen(true);
  }, [activeRange, activeSheetName, chartType]);

  const useSelectionForChart = useCallback(() => {
    const range = activeRange();
    if (!range) return;
    setChartRange(range.getA1Notation());
    setChartError("");
  }, [activeRange]);

  const insertChart = useCallback(() => {
    const data = chartDataFor(chartRange);
    if (!data.labels.length || !data.series.length) {
      setChartError("这个区域没有可绘制的数字，换一个包含分类和数值的区域");
      return;
    }
    const host = gridRef.current;
    const slot = chartSlot(charts.length, host?.clientWidth ?? 900);
    const spec: ChartSpec = {
      id: makeChartId(),
      type: chartType,
      title: chartTitle.trim() || `${CHART_TYPE_LABEL[chartType]} · ${activeSheetName}`,
      sheetName: activeSheetName || "Sheet1",
      range: chartRange,
      x: Math.min(slot.x, Math.max(0, (host?.clientWidth ?? 900) - slot.width - 8)),
      y: Math.min(slot.y, Math.max(0, (host?.clientHeight ?? 500) - slot.height - 8)),
      width: slot.width,
      height: slot.height,
      showValues: chartShowValues,
    };
    updateCharts([...charts, spec]);
    callbacksRef.current.onDirty();
    setChartOpen(false);
    setChartError("");
  }, [activeSheetName, chartDataFor, chartRange, chartShowValues, chartTitle, chartType, charts, updateCharts]);

  const moveChart = useCallback(
    (id: string, x: number, y: number) => {
      const host = gridRef.current;
      updateCharts(
        charts.map((chart) => {
          if (chart.id !== id) return chart;
          const maxX = Math.max(0, (host?.clientWidth ?? 900) - chart.width - 8);
          const maxY = Math.max(0, (host?.clientHeight ?? 500) - chart.height - 8);
          return { ...chart, x: Math.min(x, maxX), y: Math.min(y, maxY) };
        }),
      );
    },
    [charts, updateCharts],
  );

  const deleteChart = useCallback(
    (id: string) => {
      updateCharts(charts.filter((chart) => chart.id !== id));
      callbacksRef.current.onDirty();
    },
    [charts, updateCharts],
  );

  const toggleChartValues = useCallback(
    (id: string) => {
      updateCharts(charts.map((chart) => (chart.id === id ? { ...chart, showValues: !chart.showValues } : chart)));
      callbacksRef.current.onDirty();
    },
    [charts, updateCharts],
  );

  const studioData = useMemo(
    () => (chartOpen ? chartDataFor(chartRange) : EMPTY_CHART_DATA),
    [chartDataFor, chartOpen, chartRange, chartTick, activeTab],
  );

  const visibleCharts = useMemo(
    () =>
      charts
        .filter((chart) => chart.sheetName === activeSheetName)
        .map((chart) => ({ chart, data: chartDataFor(chart.range) })),
    [activeSheetName, chartDataFor, charts, chartTick, activeTab],
  );

  const visibleImages = useMemo(
    () => images.filter((image) => image.sheetName === activeSheetName),
    [activeSheetName, images],
  );

  /** 原生 drawing（图片/图表）与批注：打开时从原始包里解析，界面上只读叠加，不进模型。 */
  useEffect(() => {
    let alive = true;
    let base = EMPTY_OVERLAY;
    try {
      base = parseNativeOverlay(getNativeExtras(docPath, name));
    } catch {
      base = EMPTY_OVERLAY;
    }
    setNativeOverlay(base);
    // EMF/WMF 浏览器画不出来，交给后端转成 PNG 再补上
    void rasterizeMetafiles(base).then((upgraded) => {
      if (alive && upgraded !== base) setNativeOverlay(upgraded);
    });
    return () => { alive = false; };
  }, [docKey, docPath, name]);

  const nativeTotal = nativeOverlay.imageCount + nativeOverlay.chartCount + nativeOverlay.commentCount;
  const nativeSheet = nativeOverlay.bySheet[activeSheetName] ?? null;

  const nativeSkeleton = useMemo<SkeletonLike | null>(() => {
    const api = apiRef.current;
    if (!api) return null;
    try {
      const book = api.getActiveWorkbook();
      const sheet = book?.getActiveSheet();
      if (!book || !sheet) return null;
      const service = sheet.getInject().get(SheetSkeletonService) as {
        getSkeleton: (unitId: string, subUnitId: string) => SkeletonLike | null;
      };
      return service?.getSkeleton(book.getId(), sheet.getSheetId()) ?? null;
    } catch {
      return null;
    }
  }, [nativeTick, activeTab, loading, nativeOverlay]);

  useEffect(() => {
    if (nativeTotal === 0) return;
    const node = gridRef.current;
    if (!node) return;
    let frame = 0;
    let timer = 0;
    const bump = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setNativeTick((value) => value + 1), 60);
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        bump();
      });
    };
    node.addEventListener("wheel", schedule, { passive: true });
    node.addEventListener("pointerup", schedule);
    node.addEventListener("keydown", schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(node);
    return () => {
      node.removeEventListener("wheel", schedule);
      node.removeEventListener("pointerup", schedule);
      node.removeEventListener("keydown", schedule);
      observer.disconnect();
      window.clearTimeout(timer);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [nativeTotal]);

  const applyFormula = useCallback(
    (item: FormulaInfo, fromLibrary: boolean) => {
      const current = cellText;
      const input = inputRef.current;
      if (fromLibrary) {
        setLibraryOpen(false);
        setLibraryQuery("");
        setLibraryIndex(0);
        setSuggestPrefix(null);
        if (!(formulaEditing && current.startsWith("="))) {
          const next = `=${item.name}(`;
          skipSelectRef.current = true;
          editingRef.current = true;
          formulaOriginalRef.current = current;
          setFormulaEditing(true);
          setCellText(next);
          setCaret(next.length);
          window.requestAnimationFrame(() => {
            input?.focus();
            input?.setSelectionRange(next.length, next.length);
          });
          return;
        }
      }
      const position = input?.selectionStart ?? caret;
      const before = current.slice(0, position);
      const token = before.match(/([A-Za-z][A-Za-z0-9._]*)$/);
      const start = token ? position - token[1].length : position;
      const next = `${current.slice(0, start)}${item.name}(${current.slice(position)}`;
      const nextCaret = start + item.name.length + 1;
      editingRef.current = true;
      setFormulaEditing(true);
      setCellText(next);
      setCaret(nextCaret);
      setSuggestPrefix(null);
      setSuggestIndex(0);
      window.requestAnimationFrame(() => {
        input?.focus();
        input?.setSelectionRange(nextCaret, nextCaret);
      });
    },
    [caret, cellText],
  );

  const commitFormula = useCallback(() => {
    if (!editingRef.current) return;
    editingRef.current = false;
    setFormulaEditing(false);
    setSuggestPrefix(null);
    setLibraryOpen(false);
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    // 以最近选中的单元格为权威目标；选区在 fx-input 聚焦后可能丢失或回落到旧选区。
    let cell: { startRow: number; startColumn: number } | null = lastEditCellRef.current
      ? { startRow: lastEditCellRef.current.row, startColumn: lastEditCellRef.current.column }
      : (sheet?.getSelection()?.getCurrentCell() ?? null);
    if (!sheet || !cell) return;
    const text = cellText;
    if (text === formulaOriginalRef.current) {
      syncActiveCell();
      return;
    }
    const range = sheet.getRange(cell.startRow, cell.startColumn);
    const key = cellKey(sheet.getSheetId(), cell.startRow, cell.startColumn);
    if (!text.startsWith("=")) recordSidecarMutation(key, formulaOriginalsRef.current.get(key) ?? null);
    if (text.trim() === "") {
      formulaOriginalsRef.current.delete(key);
      formulaErrorsRef.current.delete(key);
      range.setValue({ v: null, f: null, p: null });
    } else if (text.startsWith("=")) {
      submitFormulaCell(cell.startRow, cell.startColumn, text.trim(), definedNames);
    } else if (/^-?\d+(\.\d+)?$/.test(text.trim())) {
      formulaOriginalsRef.current.delete(key);
      range.setValue(Number(text.trim()));
    } else {
      formulaOriginalsRef.current.delete(key);
      range.setValue(text);
    }
    try {
      apiRef.current?.getFormula().executeCalculation();
    } catch {
      /* ignore */
    }
    callbacksRef.current.onDirty();
    setChartTick((tick) => tick + 1);
    window.setTimeout(() => {
      syncActiveCell();
      setChartTick((tick) => tick + 1);
    }, 240);
  }, [cellText, definedNames, submitFormulaCell, syncActiveCell]);

  const sortByKeys = useCallback((keys: SortKey[]) => {
    const book = apiRef.current?.getActiveWorkbook();
    const sheet = book?.getActiveSheet();
    const range = selectedDataRange();
    if (!book || !sheet || !range) return { ok: false, message: "没有可排序的数据区域" };
    const startRow = range.getRow();
    const startColumn = range.getColumn();
    const rowCount = range.getHeight();
    const columnCount = range.getWidth();
    if (rowCount < 2 || columnCount < 1) return { ok: false, message: "请先选中包含表头的数据区域" };

    const values = range.getValues() as unknown[][];
    const formulas = range.getFormulas();
    const seen = new Set<number>();
    const keyList: { column: number; offset: number; direction: SortKey["direction"]; order: string[] }[] = [];
    for (const key of keys) {
      const column = Math.min(Math.max(key.column, startColumn), startColumn + columnCount - 1);
      if (seen.has(column)) continue;
      seen.add(column);
      keyList.push({ column, offset: column - startColumn, direction: key.direction, order: key.order ?? [] });
    }
    if (!keyList.length) return { ok: false, message: "请至少设置一个排序条件" };
    const hasHeader = detectHeaderRow(values);
    const dataStart = hasHeader ? 1 : 0;
    const dataCount = rowCount - dataStart;
    if (dataCount < 2) return { ok: false, message: "数据行不足，无法排序" };

    clearFilterInternal(true);
    const order: Record<number, number> = {};
    const indexes = Array.from({ length: dataCount }, (_, index) => index);
    indexes.sort((a, b) => {
      for (const key of keyList) {
        const left = values[dataStart + a]?.[key.offset];
        const right = values[dataStart + b]?.[key.offset];
        const leftText = toCellText(left);
        const rightText = toCellText(right);
        if (key.direction === "custom" && key.order.length > 0) {
          const leftRank = key.order.findIndex((item) => item === leftText.trim());
          const rightRank = key.order.findIndex((item) => item === rightText.trim());
          if (leftRank >= 0 && rightRank >= 0 && leftRank !== rightRank) return leftRank - rightRank;
          if (leftRank >= 0 && rightRank < 0) return -1;
          if (leftRank < 0 && rightRank >= 0) return 1;
          const fallback = leftText.localeCompare(rightText, "zh-CN", { numeric: true });
          if (fallback !== 0) return fallback;
          continue;
        }
        const leftNumber = numericLike(left);
        const rightNumber = numericLike(right);
        if (leftNumber !== null && rightNumber !== null && leftNumber !== rightNumber) {
          return key.direction === "asc" ? leftNumber - rightNumber : rightNumber - leftNumber;
        }
        if (leftNumber !== null && rightNumber === null) return -1;
        if (leftNumber === null && rightNumber !== null) return 1;
        const compared = leftText.localeCompare(rightText, "zh-CN", { numeric: true });
        if (compared !== 0) return key.direction === "asc" ? compared : -compared;
      }
      return 0;
    });

    for (let index = 0; index < dataCount; index += 1) {
      order[startRow + dataStart + index] = startRow + dataStart + indexes[index];
    }

    const executed = apiRef.current?.syncExecuteCommand("sheet.command.reorder-range", {
      unitId: book.getId(),
      subUnitId: sheet.getSheetId(),
      range: {
        startRow,
        startColumn,
        endRow: startRow + rowCount - 1,
        endColumn: startColumn + columnCount - 1,
      },
      order,
    });
    if (!executed) return { ok: false, message: "排序未执行，请重新选择数据区域" };

    // 行搬移后把同表相对行引用平移到新行，避免毛利 / 完成率等公式指到旧数据
    for (let index = 0; index < dataCount; index += 1) {
      const sourceRow = startRow + dataStart + indexes[index];
      const targetRow = startRow + dataStart + index;
      const delta = targetRow - sourceRow;
      for (let colOffset = 0; colOffset < columnCount; colOffset += 1) {
        const formula = formulas[dataStart + indexes[index]]?.[colOffset] ?? "";
        if (!formula) continue;
        const shifted = shiftFormulaRows(formula, delta);
        if (shifted !== formula) sheet.getRange(targetRow, startColumn + colOffset).setValue(shifted);
      }
    }

    try {
      apiRef.current?.getFormula().executeCalculation();
    } catch {
      /* ignore */
    }
    sheet.setActiveSelection(range);
    callbacksRef.current.onDirty();
    setChartTick((tick) => tick + 1);
    window.setTimeout(() => {
      syncActiveCell();
      setChartTick((tick) => tick + 1);
    }, 220);
    const keyLabel = keyList
      .map((key) => `${columnLabel(key.column)} ${key.direction === "asc" ? "升序" : key.direction === "desc" ? "降序" : "自定义序列"}`)
      .join("、");
    const message = `已按 ${keyLabel} 排列 ${dataCount} 行`;
    callbacksRef.current.onInfo(message);
    return { ok: true, message };
  }, [clearFilterInternal, selectedDataRange, syncActiveCell]);

  const sortBy = useCallback((direction: "asc" | "desc", explicitColumn?: number) => {
    const book = apiRef.current?.getActiveWorkbook();
    const sheet = book?.getActiveSheet();
    const range = selectedDataRange();
    if (!book || !sheet || !range) return { ok: false, message: "没有可排序的数据区域" };
    const current = sheet.getSelection()?.getCurrentCell();
    const column = explicitColumn ?? current?.startColumn ?? range.getColumn();
    return sortByKeys([{ column, direction }]);
  }, [selectedDataRange, sortByKeys]);

  const filterByConditions = useCallback((conditions: FilterCondition[], mode: FilterMode = "and") => {
    const book = apiRef.current?.getActiveWorkbook();
    const sheet = book?.getActiveSheet();
    const range = selectedDataRange();
    if (!book || !sheet || !range) return { ok: false, message: "没有可筛选的数据区域" };
    const startRow = range.getRow();
    const startColumn = range.getColumn();
    const rowCount = range.getHeight();
    const columnCount = range.getWidth();
    const values = range.getValues() as unknown[][];
    const hasHeader = detectHeaderRow(values);
    const dataStart = hasHeader ? 1 : 0;
    const dataCount = rowCount - dataStart;
    if (dataCount < 1) return { ok: false, message: "数据行不足，无法筛选" };

    const valid = conditions
      .map((condition) => {
        const column = Math.min(Math.max(condition.column, startColumn), startColumn + columnCount - 1);
        return {
          column,
          offset: column - startColumn,
          operator: condition.operator,
          value: condition.value.trim(),
        };
      })
      .filter((condition) => condition.value !== "");
    if (!valid.length) return { ok: false, message: "请至少填写一个筛选值" };

    clearFilterInternal(true);
    const matchedRows: number[] = [];
    let hideStart = -1;
    for (let index = 0; index < dataCount; index += 1) {
      const absoluteRow = startRow + dataStart + index;
      const results = valid.map((condition) =>
        matchFilter(values[dataStart + index]?.[condition.offset], condition.operator, condition.value),
      );
      const matched = mode === "and" ? results.every(Boolean) : results.some(Boolean);
      if (matched) {
        matchedRows.push(absoluteRow);
        if (hideStart >= 0) {
          sheet.hideRows(hideStart, absoluteRow - hideStart);
          hideStart = -1;
        }
      } else if (hideStart < 0) {
        hideStart = absoluteRow;
      }
    }
    if (hideStart >= 0) sheet.hideRows(hideStart, startRow + rowCount - hideStart);

    filterScopeRef.current = {
      sheetId: sheet.getSheetId(),
      startRow: startRow + dataStart,
      endRow: startRow + rowCount - 1,
      anchorRow: startRow,
      anchorColumn: startColumn,
    };
    // hideRows 会把活动区漂到末行，筛选后回到表头，避免状态栏显示成一行
    sheet.setActiveSelection(sheet.getRange(startRow, startColumn, 1, 1));
    syncActiveCell();
    const labeled = valid.map((condition) => {
      const header = hasHeader ? toCellText(values[0]?.[condition.offset]).trim() : "";
      return {
        columnLabel: `${columnLabel(condition.column)}${header ? ` ${header}` : ""}`,
        operator: filterOperatorLabel(condition.operator),
        value: condition.value,
      };
    });
    setFilterInfo({
      columnLabel: labeled[0].columnLabel,
      operator: labeled[0].operator,
      value: labeled[0].value,
      matched: matchedRows.length,
      total: dataCount,
      ...(valid.length > 1 ? { conditions: labeled, mode } : {}),
    });
    const modeText = mode === "and" ? "全部满足" : "任一满足";
    const suffix = valid.length > 1 ? ` · ${valid.length} 个条件${modeText}` : "";
    callbacksRef.current.onInfo(`筛选命中 ${matchedRows.length}/${dataCount} 行${suffix}`);
    return { ok: true, message: `筛选命中 ${matchedRows.length}/${dataCount} 行${suffix}` };
  }, [clearFilterInternal, selectedDataRange, syncActiveCell]);

  const filterBy = useCallback((column: number, operator: FilterOperator, value: string) => {
    return filterByConditions([{ column, operator, value }], "and");
  }, [filterByConditions]);

  const clearFilter = useCallback(() => {
    clearFilterInternal(false);
    window.setTimeout(() => {
      syncActiveCell();
    }, 80);
  }, [clearFilterInternal, syncActiveCell]);

  const setFreeze = useCallback((kind: "first-row" | "first-col" | "at-cell" | "none") => {
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    if (!sheet) return { ok: false, message: "表格尚未就绪" };
    if (kind === "none") {
      sheet.cancelFreeze();
    } else if (kind === "first-row") {
      sheet.setFrozenRows(1);
    } else if (kind === "first-col") {
      sheet.setFrozenColumns(1);
    } else {
      const cell = sheet.getSelection()?.getCurrentCell();
      if (!cell || (cell.startRow === 0 && cell.startColumn === 0)) {
        return { ok: false, message: "请先把光标移到要冻结的分界单元格" };
      }
      sheet.setFreeze({
        startRow: cell.startRow,
        startColumn: cell.startColumn,
        xSplit: cell.startColumn,
        ySplit: cell.startRow,
      });
    }
    const freeze = readFreezeState();
    setFreezeInfo(freeze);
    callbacksRef.current.onDirty();
    const message = kind === "none"
      ? "已取消冻结"
      : `已冻结 ${freeze?.rows ?? 0} 行 ${freeze?.columns ?? 0} 列`;
    callbacksRef.current.onInfo(message);
    return { ok: true, message };
  }, [readFreezeState]);

  const renameSheet = useCallback((name: string) => {
    const book = apiRef.current?.getActiveWorkbook();
    const sheet = book?.getActiveSheet();
    if (!book || !sheet) return false;
    const clean = name.trim().replace(/[\\/?*\[\]:]/g, "").slice(0, 31);
    if (!clean) {
      callbacksRef.current.onError("工作表名称不能为空");
      return false;
    }
    if (book.getSheets().some((item) => item.getSheetId() !== sheet.getSheetId() && item.getSheetName() === clean)) {
      callbacksRef.current.onError("工作表名称已存在");
      return false;
    }
    const oldName = sheet.getSheetName();
    if (oldName === clean) return true;
    sheet.setName(clean);
    if (charts.some((chart) => chart.sheetName === oldName)) {
      updateCharts(charts.map((chart) => chart.sheetName === oldName ? { ...chart, sheetName: clean } : chart));
    }
    if (comments.some((item) => item.sheetName === oldName)) {
      updateComments(comments.map((item) => item.sheetName === oldName ? { ...item, sheetName: clean } : item));
    }
    if (images.some((item) => item.sheetName === oldName)) {
      updateImages(images.map((item) => item.sheetName === oldName ? { ...item, sheetName: clean } : item));
    }
    refreshTabs();
    callbacksRef.current.onDirty();
    callbacksRef.current.onInfo(`工作表已改名为 ${clean}`);
    window.setTimeout(() => persistCf(), 180);
    return true;
  }, [charts, comments, images, persistCf, refreshTabs, updateCharts, updateComments, updateImages]);

  const setSheetColor = useCallback((sheetId: string, color: string) => {
    const book = apiRef.current?.getActiveWorkbook();
    const sheet = book?.getSheets().find((item) => item.getSheetId() === sheetId);
    if (!book || !sheet) return false;
    try {
      sheet.setTabColor(color || "");
    } catch {
      return false;
    }
    refreshTabs();
    callbacksRef.current.onDirty();
    callbacksRef.current.onInfo(color ? "已设置工作表标签颜色" : "已清除工作表标签颜色");
    return true;
  }, [refreshTabs]);

  const duplicateSheet = useCallback(() => {
    const book = apiRef.current?.getActiveWorkbook();
    const sheet = book?.getActiveSheet();
    if (!book || !sheet) return null;
    const copy = book.duplicateSheet(sheet);
    if (!copy) {
      callbacksRef.current.onError("复制工作表失败");
      return null;
    }
    const existing = new Set(book.getSheets().map((item) => item.getSheetName()));
    let name = `${sheet.getSheetName()} 副本`;
    let suffix = 2;
    while (existing.has(name)) {
      name = `${sheet.getSheetName()} 副本${suffix}`;
      suffix += 1;
    }
    copy.setName(name);
    copy.activate();
    refreshTabs();
    callbacksRef.current.onDirty();
    callbacksRef.current.onInfo(`已复制为 ${name}`);
    window.setTimeout(() => refreshDataContext(), 120);
    return name;
  }, [refreshDataContext, refreshTabs]);

  const deleteSheet = useCallback(() => {
    const book = apiRef.current?.getActiveWorkbook();
    const sheet = book?.getActiveSheet();
    if (!book || !sheet) return false;
    const sheets = book.getSheets();
    if (sheets.length <= 1) {
      callbacksRef.current.onError("至少保留一个工作表");
      return false;
    }
    const deletedName = sheet.getSheetName();
    const index = sheets.findIndex((item) => item.getSheetId() === sheet.getSheetId());
    const next = sheets[index + 1] ?? sheets[index - 1];
    clearFilterInternal(true);
    next.activate();
    book.deleteSheet(sheet);
    if (charts.some((chart) => chart.sheetName === deletedName)) {
      updateCharts(charts.filter((chart) => chart.sheetName !== deletedName));
    }
    if (comments.some((item) => item.sheetName === deletedName)) {
      updateComments(comments.filter((item) => item.sheetName !== deletedName));
    }
    if (images.some((item) => item.sheetName === deletedName)) {
      updateImages(images.filter((item) => item.sheetName !== deletedName));
    }
    refreshTabs();
    callbacksRef.current.onDirty();
    callbacksRef.current.onInfo(`已删除 ${deletedName}`);
    window.setTimeout(() => {
      persistCf();
      refreshDataContext();
    }, 180);
    return true;
  }, [charts, clearFilterInternal, comments, images, persistCf, refreshDataContext, refreshTabs, updateCharts, updateComments, updateImages]);

  const csvText = useCallback(() => {
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    if (!sheet) return "";
    const lastRow = Math.max(0, sheet.getLastRow());
    const lastColumn = Math.max(0, sheet.getLastColumn());
    const values = sheet.getRange(0, 0, lastRow + 1, lastColumn + 1).getValues();
    return valuesToCsv(values as unknown[][]);
  }, []);

  const hiddenRows = useCallback(() => {
    const book = apiRef.current?.getActiveWorkbook();
    const sheet = book?.getActiveSheet();
    if (!book || !sheet) return 0;
    const snapshot = book.save();
    const sheetData = snapshot.sheets?.[sheet.getSheetId()] as { rowData?: Record<string, { hd?: number }> } | undefined;
    if (!sheetData?.rowData) return 0;
    return Object.values(sheetData.rowData).filter((row) => row && row.hd === 1).length;
  }, []);

  const usedRangeA1 = useCallback(() => {
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    if (!sheet) return "A1";
    const lastRow = Math.max(0, sheet.getLastRow());
    const lastColumn = Math.max(0, sheet.getLastColumn());
    return `A1:${columnLabel(lastColumn)}${lastRow + 1}`;
  }, []);

  const buildPreview = useCallback(
    (settings: PrintSettings): PrintPreview => {
      const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
      const usedArea = usedRangeA1();
      if (!sheet) {
        return {
          sheetName: "",
          areaA1: settings.area || usedArea,
          pages: [],
          pageCount: 0,
          scale: 1,
          tableWidth: 0,
          contentWidth: 0,
          hasHeader: false,
          error: "表格尚未就绪",
        };
      }
      // 打印区域按工作表记忆：只有当前表设置过区域才沿用，避免切表后套用别的表的区域
      const activeArea = settings.areaSheet === sheet.getSheetId() ? settings.area : null;
      const areaText = activeArea || usedArea;
      const area = parseA1Range(areaText);
      if (!area) {
        return {
          sheetName: sheet.getSheetName(),
          areaA1: areaText,
          pages: [],
          pageCount: 0,
          scale: 1,
          tableWidth: 0,
          contentWidth: 0,
          hasHeader: false,
          error: "打印区域格式不正确，请使用 A1 或 A1:H20",
        };
      }
      const rows = area.endRow - area.startRow + 1;
      const columns = area.endColumn - area.startColumn + 1;
      if (rows < 1 || columns < 1) {
        return {
          sheetName: sheet.getSheetName(),
          areaA1: areaText,
          pages: [],
          pageCount: 0,
          scale: 1,
          tableWidth: 0,
          contentWidth: 0,
          hasHeader: false,
          error: "打印区域为空",
        };
      }
      if (rows * columns > 100000) {
        return {
          sheetName: sheet.getSheetName(),
          areaA1: areaText,
          pages: [],
          pageCount: 0,
          scale: 1,
          tableWidth: 0,
          contentWidth: 0,
          hasHeader: false,
          error: "打印区域过大，请控制在 10 万个单元格以内",
        };
      }
      const values = sheet.getRange(area.startRow, area.startColumn, rows, columns).getValues() as unknown[][];
      const columnWidths = Array.from({ length: columns }, (_, offset) => sheet.getColumnWidth(area.startColumn + offset));
      const rowHeights = Array.from({ length: rows }, (_, offset) => sheet.getRowHeight(area.startRow + offset));
      const snapshot = apiRef.current?.getActiveWorkbook()?.save();
      const sheetData = snapshot?.sheets?.[sheet.getSheetId()] as { rowData?: Record<string, { hd?: number }> } | undefined;
      const hiddenRows = Object.entries(sheetData?.rowData ?? {})
        .filter(([, row]) => row?.hd === 1)
        .map(([index]) => Number(index) - area.startRow)
        .filter((index) => index >= 0 && index < rows);
      return buildPrintPreview({
        sheetName: sheet.getSheetName(),
        area: activeArea,
        usedArea,
        values,
        columnWidths,
        rowHeights,
        hiddenRows,
        settings: { ...settings, area: activeArea },
      });
    },
    [usedRangeA1],
  );

  const updatePrintSettings = useCallback((patch: Partial<PrintSettings>) => {
    setPrintSettings((current) => {
      const next = normalizePrintSettings({ ...current, ...patch });
      savePrintSettings(printKeyRef.current, next);
      return next;
    });
  }, []);

  const applyPrintArea = useCallback((value: string) => {
    const text = value.replace(/\s+/g, "").toUpperCase();
    if (!parseA1Range(text)) return { ok: false, message: "打印区域格式不正确，请使用 A1 或 A1:H20" };
    const sheetId = apiRef.current?.getActiveWorkbook()?.getActiveSheet()?.getSheetId() ?? null;
    updatePrintSettings({ area: text, areaSheet: sheetId });
    return { ok: true };
  }, [updatePrintSettings]);

  const printUseSelection = useCallback(() => {
    const range = activeRange();
    if (!range) {
      callbacksRef.current.onError("请先在表格中选择打印区域");
      return;
    }
    const sheetId = apiRef.current?.getActiveWorkbook()?.getActiveSheet()?.getSheetId() ?? null;
    updatePrintSettings({ area: range.getA1Notation(), areaSheet: sheetId });
  }, [activeRange, updatePrintSettings]);

  const printUseAll = useCallback(() => {
    updatePrintSettings({ area: null, areaSheet: null });
  }, [updatePrintSettings]);

  const openPrint = useCallback(() => {
    setPrintPreview(buildPreview(printSettings));
    setPrintOpen(true);
  }, [buildPreview, printSettings]);

  const closePrint = useCallback(() => setPrintOpen(false), []);

  const runPrint = useCallback(async () => {
    if (!printPreview || printPreview.error || !printPreview.pageCount) return;
    setPrinting(true);
    try {
      // WebView2 的 window.print() 在三个平台都可用，Tauri 原生 print() 仅 macOS 支持
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)));
      window.print();
      callbacksRef.current.onInfo("已打开系统打印对话框");
    } catch (error) {
      callbacksRef.current.onError(`打印失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setPrinting(false);
    }
  }, [printPreview]);

  useEffect(() => {
    if (!printOpen) return;
    setPrintPreview(buildPreview(printSettings));
  }, [buildPreview, printOpen, printSettings]);

  const collectFindMatches = useCallback((query: string, caseSensitive: boolean) => {
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    if (!sheet || !query) return [];
    const lastRow = Math.max(0, sheet.getLastRow());
    const lastColumn = Math.max(0, sheet.getLastColumn());
    const columns = lastColumn + 1;
    const rows = Math.min(lastRow + 1, Math.max(1, Math.floor(2000000 / Math.max(1, columns))));
    if (rows <= 0) return [];
    const values = sheet.getRange(0, 0, rows, columns).getValues() as unknown[][];
    const formulas = sheet.getRange(0, 0, rows, columns).getFormulas();
    const needle = caseSensitive ? query : query.toLowerCase();
    const hits: { row: number; column: number; formula: boolean }[] = [];
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const formula = formulas[row]?.[column] ?? "";
        const text = formula || toCellText(values[row]?.[column]);
        if (!text) continue;
        const hay = caseSensitive ? text : text.toLowerCase();
        if (hay.includes(needle)) hits.push({ row, column, formula: Boolean(formula) });
      }
    }
    return hits;
  }, []);

  const focusFindMatch = useCallback((item: { row: number; column: number } | undefined) => {
    if (!item) return;
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    if (!sheet) return;
    sheet.setActiveSelection(sheet.getRange(item.row, item.column, 1, 1));
    syncActiveCell();
  }, [syncActiveCell]);

  const runFind = useCallback((rawQuery: string, caseSensitive: boolean) => {
    const query = rawQuery;
    if (!query) {
      setFindMatches([]);
      setFindIndex(0);
      setFindNotice("");
      return;
    }
    const hits = collectFindMatches(query, caseSensitive);
    setFindMatches(hits);
    setFindIndex(0);
    setFindNotice(hits.length ? `找到 ${hits.length} 处` : "没有匹配内容");
    focusFindMatch(hits[0]);
  }, [collectFindMatches, focusFindMatch]);

  const stepFind = useCallback((step: number) => {
    if (!findMatches.length) {
      const hits = collectFindMatches(findQuery, findCase);
      setFindMatches(hits);
      if (!hits.length) {
        setFindNotice(findQuery ? "没有匹配内容" : "");
        return;
      }
      setFindIndex(0);
      setFindNotice(`找到 ${hits.length} 处`);
      focusFindMatch(hits[0]);
      return;
    }
    const next = (findIndex + step + findMatches.length) % findMatches.length;
    setFindIndex(next);
    setFindNotice(`第 ${next + 1} / ${findMatches.length} 处`);
    focusFindMatch(findMatches[next]);
  }, [collectFindMatches, findCase, findIndex, findMatches, findQuery, focusFindMatch]);

  const replaceCurrent = useCallback(() => {
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    const item = findMatches[findIndex];
    if (!sheet || !findQuery || !item) {
      runFind(findQuery, findCase);
      return;
    }
    if (item.formula) {
      setFindNotice("公式单元格只查找、不替换");
      stepFind(1);
      return;
    }
    const range = sheet.getRange(item.row, item.column);
    const before = toCellText(range.getValue());
    const next = replaceTextAll(before, findQuery, findReplacement, findCase);
    range.setValue(next === "" ? { v: null, f: null, p: null } : next);
    try {
      apiRef.current?.getFormula().executeCalculation();
    } catch {
      /* ignore */
    }
    callbacksRef.current.onDirty();
    const hits = collectFindMatches(findQuery, findCase);
    setFindMatches(hits);
    const pos = Math.min(findIndex, Math.max(0, hits.length - 1));
    setFindIndex(pos);
    setFindNotice(`已替换 1 处 · 还剩 ${hits.length} 处`);
    focusFindMatch(hits[pos]);
    window.setTimeout(() => syncActiveCell(), 160);
  }, [collectFindMatches, findCase, findIndex, findMatches, findQuery, findReplacement, focusFindMatch, runFind, stepFind, syncActiveCell]);

  const replaceAll = useCallback(() => {
    const items = collectFindMatches(findQuery, findCase);
    if (!findQuery || !items.length) {
      setFindNotice(findQuery ? "没有匹配内容" : "");
      return;
    }
    const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
    if (!sheet) return;
    let count = 0;
    let skipped = 0;
    for (const item of items) {
      if (item.formula) {
        skipped += 1;
        continue;
      }
      const range = sheet.getRange(item.row, item.column);
      const before = toCellText(range.getValue());
      const next = replaceTextAll(before, findQuery, findReplacement, findCase);
      if (next === before) continue;
      range.setValue(next === "" ? { v: null, f: null, p: null } : next);
      count += 1;
    }
    try {
      apiRef.current?.getFormula().executeCalculation();
    } catch {
      /* ignore */
    }
    if (count) callbacksRef.current.onDirty();
    setFindMatches([]);
    setFindIndex(0);
    setFindNotice(
      count
        ? `已替换 ${count} 处${skipped ? `，跳过 ${skipped} 个公式单元格` : ""}`
        : "没有可替换的内容",
    );
    window.setTimeout(() => syncActiveCell(), 160);
  }, [collectFindMatches, findCase, findQuery, findReplacement, syncActiveCell]);

  const openFind = useCallback((replace = false) => {
    setFindOpen(true);
    setFindReplace(replace);
    window.setTimeout(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    }, 40);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key !== "f" && key !== "h") return;
      event.preventDefault();
      event.stopPropagation();
      openFind(key === "h");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [openFind]);

  useImperativeHandle(
    ref,
    () => ({
      saveBuffer: async () => {
        const book = apiRef.current?.getActiveWorkbook();
        if (!book) throw new Error("表格尚未就绪");
        // 筛选只是视图态，保存前先把隐藏行恢复，避免把临时筛选写死进 xlsx
        if (filterScopeRef.current) {
          clearFilterInternal(true);
          await new Promise((resolve) => window.setTimeout(resolve, 80));
          syncActiveCell();
        }
        const snapshot = book.save();
        const buffer = await snapshotToXlsx(snapshot);
        const records = collectValidationRecords(book);
        let out = records.length > 0 ? await writeValidationRecords(buffer, records) : buffer;
        out = definedNames.length > 0 ? await writeDefinedNames(out, definedNames) : out;
        // 条件格式不能只躺在 sidecar 里，必须写成 Excel 原生规则，否则别人打开 xlsx 看不到
        const cfSheets = book.getSheets().map((sheet) => ({
          sheetName: sheet.getSheetName(),
          rules: sheet.getConditionalFormattingRules() as unknown as CfWorkbookSheet["rules"],
        }));
        out = await writeConditionalFormats(out, cfSheets);
        // 桥接库会留下指向不存在部件的关系项（如 WPS 的 cellimages.xml），
        // Excel 碰到会直接拒绝打开，这里统一清掉悬空关系
        out = await sanitizePackageRelationships(out);
        return out;
      },
      workbookMeta: () => {
        const book = apiRef.current?.getActiveWorkbook();
        const cf = book
          ? book.getSheets().map((sheet) => ({
              sheetName: sheet.getSheetName(),
              rules: sheet.getConditionalFormattingRules(),
            }))
          : [];
        return { version: 1, charts, cf, print: printSettings, comments, images, styles: namedStyles };
      },
      isEditing: () => editingRef.current,
      openFind,
      findState: () => ({
        open: findOpen,
        query: findQuery,
        matches: findMatches.length,
        index: findMatches.length ? findIndex + 1 : 0,
      }),
      getSnapshot: () => {
        const snap = apiRef.current?.getActiveWorkbook()?.save() ?? null;
        if (!snap) return null;
        // 编辑栏 / 快照 `.f` 显示原始（含名称）公式；引擎内部保存的是展开后的引用。
        for (const [key, original] of formulaOriginalsRef.current) {
          const parts = key.split("!");
          if (parts.length !== 3) continue;
          const [sheetId, r, c] = parts;
          const sheetSnap = snap.sheets?.[sheetId];
          if (!sheetSnap) continue;
          sheetSnap.cellData = sheetSnap.cellData ?? {};
          const rowIdx = Number(r);
          const colIdx = Number(c);
          const book = apiRef.current?.getActiveWorkbook();
          const sh = book?.getSheetBySheetId(sheetId);
          if (sh) {
            const erange = sh.getRange(rowIdx, colIdx);
            const ev = erange.getValue();
            const ef = erange.getFormula();
            // 引擎已空则不据侧记凭空造 cell（撤销回空场景）。
            if ((ev === null || ev === undefined) && !ef) continue;
          }
          sheetSnap.cellData[rowIdx] = sheetSnap.cellData[rowIdx] ?? {};
          const cell = sheetSnap.cellData[rowIdx][colIdx] ?? { v: null };
          cell.f = original;
          sheetSnap.cellData[rowIdx][colIdx] = cell;
        }
        return snap;
      },
      undo: () => {
        apiRef.current?.getActiveWorkbook()?.undo();
      },
      redo: () => {
        apiRef.current?.getActiveWorkbook()?.redo();
      },
      sheetCount: () => apiRef.current?.getActiveWorkbook()?.getSheets().length ?? 0,
      sheetTabs: () => tabs.map((tab) => ({ id: tab.id, name: tab.name, color: tab.color })),
      selectCell: (row, column) => {
        lastEditCellRef.current = { row, column };
        apiRef.current?.getActiveWorkbook()?.getActiveSheet()?.getRange(row, column).activate();
        syncActiveCell();
        applyBrushAtActive();
      },
      selectRange: (startRow, startColumn, endRow, endColumn) => {
        const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
        if (!sheet) return;
        sheet.setActiveSelection(
          sheet.getRange(
            startRow,
            startColumn,
            Math.max(1, endRow - startRow + 1),
            Math.max(1, endColumn - startColumn + 1),
          ),
        );
        syncActiveCell();
        applyBrushAtActive();
      },
      selectionA1: () => activeRange()?.getA1Notation() ?? null,
      conditionalRuleCount: () => {
        const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
        return sheet?.getConditionalFormattingRules().length ?? 0;
      },
      applyConditional: (kind, formula) => applyConditional(kind, formula),
      copyConditionalTo: (path, nextName) => {
        const book = apiRef.current?.getActiveWorkbook();
        if (!book) return;
        const groups = book.getSheets().map((sheet) => ({
          sheetName: sheet.getSheetName(),
          rules: sheet.getConditionalFormattingRules(),
        }));
        saveCfRules(cfStorageKey(path, nextName), groups);
      },
      validationCount: () => {
        const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
        return sheet?.getDataValidations().length ?? 0;
      },
      validationForCell: (row, column) => {
        const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
        const rule = sheet?.getRange(row, column).getDataValidation();
        return rule ? summarizeValidationRule(rule) : null;
      },
      validationStatus: async (row, column) => {
        const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
        if (!sheet) return null;
        const matrix = await sheet.getRange(row, column).getValidatorStatus();
        return matrix[0]?.[0] ?? null;
      },
      openPivot,
      cellStyle: (row, column) => {
        const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
        return (sheet?.getRange(row, column).getCellStyleData() as unknown as Record<string, unknown>) ?? null;
      },
      sortBy,
      sortByKeys,
      filterBy,
      filterByConditions,
      clearFilter,
      filterInfo: () => filterInfo,
      freeze: setFreeze,
      freezeState: () => readFreezeState(),
      sheetNames: () => apiRef.current?.getActiveWorkbook()?.getSheets().map((sheet) => sheet.getSheetName()) ?? [],
      activeSheetName: () => apiRef.current?.getActiveWorkbook()?.getActiveSheet()?.getSheetName() ?? "",
      renameSheet,
      setSheetColor,
      duplicateSheet,
      addSheet,
      deleteSheet,
      csvText,
      hiddenRows,
      openPrint,
      addImage: (dataUrl: string, imageName: string) => placeImage(dataUrl, imageName),
      commentCount: () => comments.length,
      imageCount: () => images.length,
      nativeCounts: () => ({
        images: nativeOverlay.imageCount,
        charts: nativeOverlay.chartCount,
        comments: nativeOverlay.commentCount,
        visibleAnchors:
          (nativeOverlay.bySheet[activeSheetName]?.anchors.length ?? 0) +
          (nativeOverlay.bySheet[activeSheetName]?.comments.length ?? 0),
      }),
      printInfo: () => ({
        open: printOpen,
        settings: printSettings,
        preview: printPreview
          ? {
              areaA1: printPreview.areaA1,
              pageCount: printPreview.pageCount,
              scale: printPreview.scale,
              tableWidth: printPreview.tableWidth,
              contentWidth: printPreview.contentWidth,
              error: printPreview.error,
              pages: printPreview.pages.map((page) => ({
                number: page.number,
                total: page.total,
                rows: page.rows.length,
                width: page.width,
                firstCell: page.rows[0]?.cells[0] ?? "",
              })),
            }
          : null,
      }),
      listStyles: () => namedStyles.map((item) => ({ ...item, style: { ...item.style } })),
      applyFormat,
      saveStyle: saveStyleFromSelection,
      applyStyle: applyStyleById,
      renameStyle: renameStyleById,
      deleteStyle: deleteStyleById,
      listDefinedNames: () => definedNames.map((item) => ({ ...item })),
      saveDefinedName,
      renameDefinedName: renameDefinedNameById,
      deleteDefinedName: deleteDefinedNameById,
      setCell: setCellValue,
      cellFormula: (row: number, column: number) => {
        const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
        if (!sheet) return null;
        const key = cellKey(sheet.getSheetId(), row, column);
        return formulaOriginalsRef.current.get(key) ?? sheet.getRange(row, column).getFormula();
      },
      namesPanelOpen: () => nameManagerOpen,
      openNames: () => setNameManagerOpen(true),
      brushState: () => ({ mode: brushModeRef.current, source: brushSourceRef.current }),
      armBrush,
      cancelBrush,
      stylesPanelOpen: () => styleLibraryOpen,
    }),
    [
      activeRange,
      charts,
      comments,
      images,
      clearFilter,
      clearFilterInternal,
      csvText,
      deleteSheet,
      duplicateSheet,
      filterBy,
      filterInfo,
      findIndex,
      findMatches,
      findOpen,
      findQuery,
      hiddenRows,
      openFind,
      openPivot,
      openPrint,
      placeImage,
      printOpen,
      printPreview,
      printSettings,
      readFreezeState,
      renameSheet,
      setFreeze,
      setSheetColor,
      sortBy,
      sortByKeys,
      filterByConditions,
      syncActiveCell,
      tabs,
      namedStyles,
      applyFormat,
      saveStyleFromSelection,
      applyStyleById,
      renameStyleById,
      deleteStyleById,
      definedNames,
      saveDefinedName,
      renameDefinedNameById,
      deleteDefinedNameById,
      setCellValue,
      nameManagerOpen,
      armBrush,
      cancelBrush,
      applyBrushAtActive,
      styleLibraryOpen,
    ],
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let bookListener: { dispose: () => void } | null = null;
    let selectionListener: { dispose: () => void } | null = null;
    let listenTimer: number | undefined;
    let armed = false;
    const arm = () => {
      armed = true;
    };
    host.innerHTML = "";
    const container = document.createElement("div");
    container.className = "univer-container";
    container.style.width = "100%";
    container.style.height = "100%";
    host.appendChild(container);
    container.addEventListener("pointerdown", arm, true);
    container.addEventListener("keydown", arm, true);

    setLoading(true);
    setLoadingText(bytes ? "正在解析 xlsx…" : "正在准备表格…");
    callbacksRef.current.onState("loading");
    filterScopeRef.current = null;
    setFilterInfo(null);
    setFreezeInfo(null);
    setDataContext(EMPTY_DATA_CONTEXT);

    const { univer, univerAPI } = createUniver({
      locale: LocaleType.ZH_CN,
      locales: {
        [LocaleType.ZH_CN]: mergeLocales(UniverPresetSheetsCoreZhCN, UniverSheetsDataValidationZhCN, UniverSheetsDataValidationUIZhCN),
      },
      presets: [
        UniverSheetsCorePreset({
          container,
          header: false,
          toolbar: false,
          footer: false,
          formulaBar: true,
          contextMenu: true,
        }),
      ],
      plugins: [
        UniverSheetsConditionalFormattingPlugin,
        UniverSheetsConditionalFormattingUIPlugin,
        UniverSheetsDataValidationPlugin,
        UniverSheetsDataValidationUIPlugin,
      ],
    });
    apiRef.current = univerAPI;
    univerRef.current = univer as unknown as NonNullable<typeof univerRef.current>;
    univerAPI.toggleDarkMode(dark);

    const boot = async () => {
      let snapshot: IWorkbookData | undefined;
      let validationRecords: SheetValidationRecords[] = [];
      let definedNameRecords: DefinedNameEntry[] = [];
      let cfSpecs: CfSpec[] = [];
      if (bytes) {
        snapshot = await xlsxToSnapshot(bytes, name);
        try {
          validationRecords = await readValidationRecords(bytes);
        } catch {
          validationRecords = [];
        }
        try {
          cfSpecs = await readConditionalFormats(bytes);
        } catch {
          cfSpecs = [];
        }
        try {
          definedNameRecords = await readDefinedNames(bytes);
        } catch {
          definedNameRecords = [];
        }
      }
      if (disposed) return;
      const book = univerAPI.createWorkbook(snapshot ?? {});
      bookRef.current = book;
      formulaOriginalsRef.current.clear();
      formulaErrorsRef.current.clear();
      sidecarUndoStackRef.current = [];
      sidecarRedoStackRef.current = [];
      if (definedNameRecords.length > 0) {
        try {
          const wb = book as unknown as {
            insertDefinedName: (name: string, ref: string) => void;
            getDefinedName: (name: string) => unknown;
          };
          for (const entry of definedNameRecords) {
            if (!wb.getDefinedName?.(entry.name)) wb.insertDefinedName(entry.name, entry.formulaOrRefString);
          }
          setDefinedNames(definedNameRecords);
        } catch (err) {
          callbacksRef.current.onError(err instanceof Error ? err.message : String(err));
        }
      }
      if (validationRecords.length > 0) {
        try {
          applyValidationRecords(univerAPI, book, validationRecords);
        } catch (err) {
          callbacksRef.current.onError(err instanceof Error ? err.message : String(err));
        }
      }
      // 旧文件 / 桥接导入可能把整张已用区域写成活动选区，Univer 会为首屏绘制整块选区。
      // 只收敛异常的大选区；普通文件的 A1 / 小选区保持原样，避免合并单元格被改选到下一行。
      for (const sheet of book.getSheets()) {
        try {
          const active = sheet.getSelection()?.getActiveRange();
          const cells = active ? active.getHeight() * active.getWidth() : 0;
          if (!active || cells > 5000 || active.getHeight() > 500 || active.getWidth() > 200) {
            sheet.setActiveSelection(sheet.getRange(0, 0, 1, 1));
          }
        } catch {
          /* 隐藏表或异常区域不影响打开 */
        }
      }
      if (!bytes && initialRows && initialRows.length > 0) {
        const sheet = book.getActiveSheet();
        if (sheet) {
          const columns = Math.max(1, ...initialRows.map((row) => row.length));
          const matrix = initialRows.map((row) =>
            Array.from({ length: columns }, (_, index) => row[index] ?? ""),
          );
          sheet.getRange(0, 0, matrix.length, columns).setValues(matrix);
          // CSV 没有列宽 / 行高信息，按内容给一个可读的初始宽度，避免中文和带逗号客户名溢出
          const widths = Array.from({ length: columns }, () => 8);
          matrix.forEach((row, rowIndex) => {
            row.forEach((cell, columnIndex) => {
              const text = cell === null || cell === undefined ? "" : String(cell);
              const visual = [...text].reduce((sum, char) => sum + (char.charCodeAt(0) > 255 ? 2 : 1), 0);
              widths[columnIndex] = Math.max(widths[columnIndex], visual);
              const lines = text.split(/\r?\n/).length;
              if (lines > 1) {
                sheet.setRowHeight(rowIndex, Math.min(96, 24 * lines));
                sheet.getRange(rowIndex, columnIndex, 1, 1).setWrapStrategy(WrapStrategy.WRAP);
              }
            });
          });
          widths.forEach((length, columnIndex) => {
            sheet.setColumnWidth(columnIndex, Math.min(240, Math.max(76, length * 9 + 16)));
          });
          if (initialSheetName) {
            const clean = initialSheetName.replace(/[\\/?*\[\]:]/g, "").slice(0, 31) || "Sheet1";
            try {
              sheet.setName(clean);
            } catch {
              /* 名称冲突时保留默认 Sheet1 */
            }
          }
          sheet.setActiveSelection(sheet.getRange(0, 0, 1, 1));
        }
      }
      const sidecarGroups = loadCfRules(cfStorageKey(docPath, name));
      for (const group of sidecarGroups) {
        const sheet = book.getSheetByName(group.sheetName);
        if (!sheet || sheet.getConditionalFormattingRules().length > 0) continue;
        for (const rule of group.rules) sheet.addConditionalFormattingRule(rule);
      }
      // xlsx 自带的条件格式（色阶 / 数据条 / 图标集 / 数值与公式规则）在桥接层会丢，这里按原生 XML 补回
      if (cfSpecs.length > 0) {
        try {
          applyConditionalFormats(book, cfSpecs);
        } catch (err) {
          callbacksRef.current.onError(err instanceof Error ? err.message : String(err));
        }
      }
      selectionListener = book.onSelectionChange(() => {
        syncActiveCell();
        refreshTabs();
        applyBrushAtActive();
      });
      // 导入的公式只带字符串，需要主动算一遍
      try {
        univerAPI.getFormula().executeCalculation();
        window.setTimeout(() => syncActiveCell(), 260);
      } catch {
        /* 公式引擎在极端数据下可能拒绝执行，交给下一轮输入触发 */
      }
      // 建簿本身会触发一批内部命令；等首帧稳定后再开始监听用户修改
      const timer = window.setTimeout(() => {
        if (disposed) return;
        bookListener = book.onCommandExecuted((command) => {
          const id = String((command as { id?: string })?.id ?? "?");
          if (id === "univer.command.undo" || id === "univer.command.redo") {
            if (id === "univer.command.undo") applySidecarUndo();
            else applySidecarRedo();
            reconcileSidecar();
            window.setTimeout(() => {
              syncActiveCell();
              setChartTick((tick) => tick + 1);
            }, 60);
            return;
          }
          const viewOnly =
            id.startsWith("sheet.operation.") ||
            id.includes("selection") ||
            id.includes("scroll") ||
            id.includes("zoom") ||
            id.includes("set-activate-cell");
          if (armed && !viewOnly) {
            callbacksRef.current.onDirty();
          }
          if (!viewOnly) setChartTick((tick) => tick + 1);
          if (!editingRef.current) syncActiveCell();
        });
      }, 320);
      listenTimer = timer;
      setLoading(false);
      callbacksRef.current.onState("ready");
      refreshTabs();
      callbacksRef.current.onReady(book.getSheets().length);
    };

    boot().catch((err) => {
      if (disposed) return;
      const message = err instanceof Error ? err.message : String(err);
      setLoading(false);
      setLoadingText("表格打开失败");
      callbacksRef.current.onState("error", message);
      callbacksRef.current.onError(message);
    });

    const onResize = () => window.requestAnimationFrame(() => {
      if (!disposed) syncActiveCell();
    });
    window.addEventListener("resize", onResize);

    return () => {
      disposed = true;
      window.removeEventListener("resize", onResize);
      if (listenTimer) window.clearTimeout(listenTimer);
      container.removeEventListener("pointerdown", arm, true);
      container.removeEventListener("keydown", arm, true);
      selectionListener?.dispose();
      bookListener?.dispose();
      apiRef.current = null;
      univerRef.current = null;
      bookRef.current = null;
      // 让 React 先完成卸载，再释放 Univer 的渲染循环，避免卸载阶段抢渲染
      const own = container;
      window.setTimeout(() => {
        try {
          univer.dispose();
        } catch {
          /* 卸载阶段忽略 */
        }
        own.remove();
      }, 0);
    };
  }, [docKey]);

  useEffect(() => {
    if (!libraryOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && (target.closest(".fx-library") || target.closest(".fx-mark"))) {
        return;
      }
      setLibraryOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLibraryOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [libraryOpen]);

  useEffect(() => {
    if (!cellToolsOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && (target.closest(".cell-tools") || target.closest(".cell-tools-mark"))) {
        return;
      }
      setCellToolsOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setCellToolsOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [cellToolsOpen]);

  useEffect(() => {
    if (!validationOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && (target.closest(".dv-panel") || target.closest(".dv-mark"))) {
        return;
      }
      setValidationOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setValidationOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [validationOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && brushModeRef.current !== "off") {
        event.stopPropagation();
        cancelBrush();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [cancelBrush]);

  const activeSheetComments = comments.filter((item) => item.sheetName === activeSheetName);
  const activeComment = activeSheetComments.find(
    (item) => item.row === activeRow && item.column === activeColumn,
  );

  return (
    <div className={`sheet-host${brushMode !== "off" ? " brushing" : ""}`}>
      <div className={`sheet-ribbon${ribbonTab === "开始" ? " is-format" : ""}${ribbonTab === "数据" ? " is-data" : ""}`}>
        {ribbonTab === "开始" ? (
          <>
            <FormatToolbar
              state={formatState}
              onFormat={applyFormat}
              onConditional={applyConditional}
              onOpenChart={openChart}
              brushMode={brushMode}
              onBrushArm={armBrush}
              onBrushCancel={cancelBrush}
              stylesOpen={styleLibraryOpen}
              onOpenStyles={() => {
                setStyleLibraryOpen((open) => !open);
                setCellToolsOpen(false);
                setValidationOpen(false);
              }}
            />
            <RibbonGroup label="单元格">
              <RibbonButton icon={<IconGrid />} label="单元格工具" onClick={() => setCellToolsOpen(true)} active={cellToolsOpen} />
              <RibbonButton icon={<IconGrid />} label="数据验证" onClick={() => { setValidationOpen(true); setCellToolsOpen(false); }} active={validationOpen} />
              <RibbonButton icon={<span className="rb-glyph">Ab</span>} label="名称" onClick={() => { setNameManagerOpen((o) => !o); setCellToolsOpen(false); setValidationOpen(false); setStyleLibraryOpen(false); }} active={nameManagerOpen} />
            </RibbonGroup>
            <RibbonGroup label="编辑">
              <RibbonButton icon={<IconSearch />} label="查找" onClick={() => openFind(false)} active={findOpen} />
              <RibbonButton icon={<IconSearch />} label="替换" onClick={() => openFind(true)} />
              <RibbonButton icon={<IconPlus />} label="批注" onClick={() => setCommentOpen(true)} active={commentOpen} />
            </RibbonGroup>
            <RibbonGroup label="工作表">
              <RibbonButton icon={<IconPlus />} label="新建" onClick={addSheet} />
              <RibbonButton icon={<IconFolder />} label="复制" onClick={duplicateSheet} />
              <RibbonButton icon={<IconGrid />} label="删除" onClick={deleteSheet} />
            </RibbonGroup>
            <RibbonGroup label="输出">
              <RibbonButton icon={<IconPrint />} label="打印预览" onClick={openPrint} active={printOpen} />
              <RibbonButton icon={<IconSave />} label="保存 xlsx" onClick={onSave} />
            </RibbonGroup>
          </>
        ) : null}
        {ribbonTab === "数据" ? (
          <DataToolbar
            context={dataContext}
            filter={filterInfo}
            freeze={freezeInfo}
            sheets={tabs}
            activeSheetId={activeTab}
            onSort={(keys) => sortByKeys(keys)}
            onFilter={filterByConditions}
            onClearFilter={clearFilter}
            onFreeze={setFreeze}
            onImportCsv={onCsvImport}
            onExportCsv={onCsvExport}
            onActivateSheet={activateTab}
            onRenameSheet={renameSheet}
            onSetSheetColor={setSheetColor}
            onDuplicateSheet={duplicateSheet}
            onDeleteSheet={deleteSheet}
            onAddSheet={addSheet}
            onPivot={openPivot}
            onSplitColumns={splitColumns}
          />
        ) : null}
        {ribbonTab === "页面布局" ? (
          <>
            <RibbonGroup label="纸张方向">
              <RibbonChoice label="纵向" active={printSettings.orientation === "portrait"} onClick={() => updatePrintSettings({ orientation: "portrait" })} />
              <RibbonChoice label="横向" active={printSettings.orientation === "landscape"} onClick={() => updatePrintSettings({ orientation: "landscape" })} />
            </RibbonGroup>
            <RibbonGroup label="页边距">
              <RibbonChoice label="常规" active={printSettings.marginMm === 12} onClick={() => updatePrintSettings({ marginMm: 12 })} />
              <RibbonChoice label="窄" active={printSettings.marginMm === 8} onClick={() => updatePrintSettings({ marginMm: 8 })} />
              <RibbonChoice label="宽" active={printSettings.marginMm === 20} onClick={() => updatePrintSettings({ marginMm: 20 })} />
            </RibbonGroup>
            <RibbonGroup label="打印区域">
              <RibbonButton icon={<IconGrid />} label="设为选区" onClick={printUseSelection} />
              <RibbonButton icon={<IconGrid />} label="清除区域" onClick={printUseAll} />
              <div className="rb-stats"><span>区域 <b>{printSettings.area ?? "整表"}</b></span></div>
            </RibbonGroup>
            <RibbonGroup label="网格线">
              <RibbonChoice label={printSettings.showGrid ? "打印网格线 开" : "打印网格线 关"} active={printSettings.showGrid} onClick={() => updatePrintSettings({ showGrid: !printSettings.showGrid })} />
            </RibbonGroup>
            <RibbonGroup label="缩放">
              <RibbonChoice label="适应一页" active={printSettings.scaleMode === "fit"} onClick={() => updatePrintSettings({ scaleMode: "fit" })} />
              {[100, 90, 80, 70].map((percent) => (
                <RibbonChoice key={percent} label={`${percent}%`} active={printSettings.scaleMode === "percent" && printSettings.percent === percent} onClick={() => updatePrintSettings({ scaleMode: "percent", percent })} />
              ))}
            </RibbonGroup>
            <RibbonGroup label="预览">
              <RibbonButton icon={<IconPrint />} label="打印预览" onClick={openPrint} active={printOpen} />
            </RibbonGroup>
          </>
        ) : null}
        {ribbonTab === "插入" ? (
          <>
            <RibbonGroup label="对象">
              <RibbonButton icon={<IconGrid />} label="图表" onClick={openChart} />
              <RibbonButton icon={<IconPlus />} label="工作表" onClick={addSheet} />
              <RibbonButton icon={<IconPlus />} label="批注" onClick={() => setCommentOpen(true)} active={commentOpen} />
            </RibbonGroup>
            <RibbonGroup label="数据">
              <RibbonButton icon={<IconFolder />} label="导入数据" onClick={onCsvImport} />
              <RibbonButton icon={<IconGrid />} label="透视表" onClick={openPivot} />
            </RibbonGroup>
            <RibbonGroup label="导航">
              <RibbonButton icon={<IconSearch />} label="查找" onClick={() => openFind(false)} />
              <RibbonButton icon={<IconSearch />} label="替换" onClick={() => openFind(true)} />
            </RibbonGroup>
          </>
        ) : null}
        {ribbonTab === "公式" ? (
          <>
            <RibbonGroup label="函数">
              <RibbonButton
                icon={<span className="rb-glyph">fx</span>}
                label="函数库"
                onClick={() => {
                  setLibraryOpen(true);
                  setLibraryQuery("");
                  setLibraryCommon(false);
                  setLibraryIndex(0);
                  setValidationOpen(false);
                }}
                active={libraryOpen}
              />
              <RibbonButton icon={<IconSearch />} label="插入函数" onClick={() => { setLibraryOpen(true); openFind(false); }} />
            </RibbonGroup>
            <RibbonGroup label="计算">
              <RibbonButton icon={<IconGrid />} label="透视汇总" onClick={openPivot} />
              <RibbonButton icon={<IconSearch />} label="查找引用" onClick={() => openFind(false)} />
            </RibbonGroup>
            <RibbonGroup label="检查">
              <RibbonButton icon={<span className="rb-glyph">✓</span>} label="数据验证" onClick={() => setValidationOpen(true)} active={validationOpen} />
            </RibbonGroup>
          </>
        ) : null}
        {ribbonTab === "审阅" ? (
          <>
            <RibbonGroup label="批注">
              <RibbonButton icon={<IconPlus />} label="单元格批注" onClick={() => setCommentOpen(true)} active={commentOpen} />
              <div className="rb-stats">
                <span>本表批注 <b>{activeSheetComments.length}</b></span>
                <span>当前单元格 {activeComment ? "有" : "无"}</span>
              </div>
            </RibbonGroup>
            <RibbonGroup label="验证">
              <RibbonButton icon={<span className="rb-glyph">✓</span>} label="数据验证" onClick={() => setValidationOpen(true)} active={validationOpen} />
            </RibbonGroup>
            <RibbonGroup label="定位">
              <div className="rb-stats wide">
                <span>区域 <b>{dataContext.rangeA1}</b></span>
                <span>当前 <b>{dataContext.currentLabel}</b></span>
              </div>
            </RibbonGroup>
          </>
        ) : null}
        {ribbonTab === "视图" ? (
          <>
            <RibbonGroup label="冻结窗格">
              <RibbonChoice label="冻结首行" onClick={() => setFreeze("first-row")} active={Boolean(freezeInfo?.rows === 1 && freezeInfo.columns === 0)} />
              <RibbonChoice label="冻结首列" onClick={() => setFreeze("first-col")} active={Boolean(freezeInfo?.columns === 1 && freezeInfo.rows === 0)} />
              <RibbonChoice label="冻结到此格" onClick={() => setFreeze("at-cell")} />
              <RibbonChoice label="取消冻结" onClick={() => setFreeze("none")} active={!freezeInfo || (!freezeInfo.rows && !freezeInfo.columns)} />
            </RibbonGroup>
            <RibbonGroup label="工作簿">
              <div className="rb-stats wide">
                <span>工作表 <b>{tabs.length}</b></span>
                <span>当前 <b>{activeSheetName}</b></span>
                <span>行 <b>{dataContext.rowCount}</b></span>
              </div>
            </RibbonGroup>
            <RibbonGroup label="窗口">
              <RibbonButton icon={<IconGrid />} label="单元格工具" onClick={() => setCellToolsOpen(true)} active={cellToolsOpen} />
              <RibbonButton icon={<IconSearch />} label="查找" onClick={() => openFind(false)} active={findOpen} />
            </RibbonGroup>
          </>
        ) : null}
        {ribbonTab === "导出" ? (
          <>
            <RibbonGroup label="数据">
              <RibbonButton icon={<IconFolder />} label="导入 CSV" onClick={onCsvImport} />
              <RibbonButton icon={<IconSave />} label="导出 CSV" onClick={onCsvExport} />
            </RibbonGroup>
            <RibbonGroup label="工作簿">
              <RibbonButton icon={<IconSave />} label="保存 xlsx" onClick={onSave} />
            </RibbonGroup>
            <RibbonGroup label="打印">
              <RibbonButton icon={<IconPrint />} label="打印与预览" onClick={openPrint} />
            </RibbonGroup>
          </>
        ) : null}
      </div>
      <div className={`formula-bar${formulaEditing ? " editing" : ""}`}>
        <span className="name-box" title="当前单元格">
          {activeAddr}
        </span>
        <button
          type="button"
          className={`fx-mark${libraryOpen ? " active" : ""}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            setLibraryOpen((open) => !open);
            setLibraryQuery("");
            setLibraryCommon(false);
            setLibraryIndex(0);
            setSuggestPrefix(null);
          }}
          title="打开函数库"
        >
          fx
        </button>
        <button
          type="button"
          className={`find-mark${findOpen ? " active" : ""}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => openFind(false)}
          title="查找与替换（Ctrl+F）"
          aria-label="查找与替换"
        >
          <svg viewBox="0 0 16 16" aria-hidden>
            <circle cx="7" cy="7" r="4.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <path d="M10.3 10.3 14 14" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        </button>
        <button
          type="button"
          className={`cell-tools-mark${cellToolsOpen ? " active" : ""}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            setCellToolsOpen((open) => !open);
            setLibraryOpen(false);
            setValidationOpen(false);
          }}
          title="单元格工具：合并、边框、换行、行列"
          aria-label="单元格工具"
        >
          <svg viewBox="0 0 16 16" aria-hidden>
            <rect x="2" y="2" width="12" height="12" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.2" />
            <path d="M6 2v12M10 2v12M2 6h12M2 10h12" stroke="currentColor" strokeWidth="0.8" opacity=".55" />
            <circle cx="13.5" cy="13.5" r="2.4" fill="#fff" stroke="currentColor" strokeWidth="1" />
            <path d="M13.5 12.2v2.6M12.2 13.5h2.6" stroke="currentColor" strokeWidth="0.9" />
          </svg>
        </button>
        <button
          type="button"
          className={`dv-mark${validationOpen ? " active" : ""}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (validationOpen) setValidationOpen(false);
            else openValidation();
          }}
          title="数据验证：下拉列表、数值范围"
          aria-label="数据验证"
        >
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M8 1.9 13 3.8v4.3c0 3-2 5.1-5 6.1-3-1-5-3.1-5-6.1V3.8L8 1.9Z" fill="none" stroke="currentColor" strokeWidth="1.2" />
            <path d="m5.9 8 1.5 1.5 2.9-3" stroke="currentColor" strokeWidth="1.3" fill="none" />
          </svg>
        </button>
        <button
          type="button"
          className={`comment-mark${commentOpen ? " active" : ""}${activeComment ? " has-note" : ""}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setCommentOpen((open) => !open)}
          title={activeComment ? `批注：${activeComment.text}` : "单元格批注"}
          aria-label="单元格批注"
        >
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M2.5 3.2h11v7.4H8l-3.2 2.7v-2.7h-2.3Z" fill="none" stroke="currentColor" strokeWidth="1.2" />
            <path d="M5 6h6M5 8.2h4" stroke="currentColor" strokeWidth="1" opacity=".65" />
          </svg>
          {activeComment ? <i className="comment-dot" /> : null}
        </button>
        <button
          type="button"
          className="image-mark"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => { void insertImage(); }}
          title="插入浮动图片"
          aria-label="插入浮动图片"
        >
          <svg viewBox="0 0 16 16" aria-hidden>
            <rect x="2.2" y="3" width="11.6" height="10" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.2" />
            <circle cx="5.4" cy="6.2" r="1.1" fill="currentColor" opacity=".7" />
            <path d="m3.4 11.4 3-3 2.2 2.1 2-2.2 2.6 3.1" fill="none" stroke="currentColor" strokeWidth="1.1" />
          </svg>
        </button>
        <input
          ref={inputRef}
          className="fx-input"
          value={cellText}
          spellCheck={false}
          autoComplete="off"
          placeholder="输入内容或公式，例如 =SUM(B3:B5)"
          onChange={(e) => {
            const next = e.target.value;
            const nextCaret = e.target.selectionStart ?? next.length;
            setCellText(next);
            setCaret(nextCaret);
            setSuggestPrefix(formulaToken(next, nextCaret));
            setSuggestIndex(0);
          }}
          onFocus={(e) => {
            const input = e.currentTarget;
            editingRef.current = true;
            setFormulaEditing(true);
            const sel = apiRef.current?.getActiveWorkbook()?.getActiveSheet()?.getSelection()?.getCurrentCell();
            if (sel) lastEditCellRef.current = { row: sel.startRow, column: sel.startColumn };
            if (skipSelectRef.current) {
              skipSelectRef.current = false;
              window.requestAnimationFrame(() =>
                input.setSelectionRange(input.value.length, input.value.length),
              );
              return;
            }
            formulaOriginalRef.current = cellText;
            window.requestAnimationFrame(() => input.select());
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onClick={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onBlur={(event) => {
            const next = event.relatedTarget;
            if (next instanceof Element && next.closest(".fx-library")) return;
            commitFormula();
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              if (libraryOpen) {
                e.preventDefault();
                setLibraryOpen(false);
                return;
              }
              if (suggestPrefix !== null) {
                e.preventDefault();
                setSuggestPrefix(null);
                return;
              }
              e.preventDefault();
              editingRef.current = false;
              setFormulaEditing(false);
              setCellText(formulaOriginalRef.current);
              (e.currentTarget as HTMLInputElement).blur();
              return;
            }
            if (suggestOpen && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              setSuggestIndex((index) => (index + step + suggestions.length) % suggestions.length);
              return;
            }
            if (suggestOpen && (e.key === "Tab" || e.key === "Enter")) {
              e.preventDefault();
              applyFormula(suggestions[Math.min(suggestIndex, suggestions.length - 1)], false);
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              commitFormula();
              (e.currentTarget as HTMLInputElement).blur();
            }
          }}
        />
        {libraryOpen ? (
          <FormulaHelper
            mode="library"
            items={libraryItems}
            total={FORMULA_COUNT}
            common={libraryCommon}
            query={libraryQuery}
            activeIndex={libraryIndex}
            onQuery={(value) => {
              setLibraryQuery(value);
              setLibraryIndex(0);
            }}
            onToggleCommon={() => {
              setLibraryCommon((value) => !value);
              setLibraryIndex(0);
            }}
            onActiveIndex={setLibraryIndex}
            onPick={(item) => applyFormula(item, true)}
            onClose={() => setLibraryOpen(false)}
          />
        ) : null}
        {suggestOpen ? (
          <FormulaHelper
            mode="suggest"
            items={suggestions}
            total={FORMULA_COUNT}
            common={false}
            query={suggestPrefix ?? ""}
            activeIndex={suggestIndex}
            onQuery={() => undefined}
            onToggleCommon={() => undefined}
            onActiveIndex={setSuggestIndex}
            onPick={(item) => applyFormula(item, false)}
            onClose={() => setSuggestPrefix(null)}
          />
        ) : null}
        {cellToolsOpen ? (
          <CellTools
            state={cellToolState}
            rangeA1={activeRange()?.getA1Notation() ?? activeAddr}
            onAction={applyCellTool}
            onClose={() => setCellToolsOpen(false)}
          />
        ) : null}
        {validationOpen ? (
          <ValidationPanel
            rangeA1={activeRange()?.getA1Notation() ?? activeAddr}
            summary={validationSummary}
            onApply={applyValidation}
            onClear={clearValidation}
            onClose={() => setValidationOpen(false)}
          />
        ) : null}
        {styleLibraryOpen ? (
          <StyleLibraryPanel
            styles={namedStyles}
            rangeA1={activeRange()?.getA1Notation() ?? activeAddr}
            hasSelection={Boolean(activeRange())}
            onSave={saveStyleFromSelection}
            onApply={applyStyleById}
            onRename={renameStyleById}
            onDelete={deleteStyleById}
            onClose={() => setStyleLibraryOpen(false)}
          />
        ) : null}
        {nameManagerOpen ? (
          <NameManagerPanel
            names={definedNames}
            onSave={saveDefinedName}
            onRename={renameDefinedNameById}
            onDelete={deleteDefinedNameById}
            onClose={() => setNameManagerOpen(false)}
          />
        ) : null}
        <PivotPanel
          source={pivotOpen ? pivotSource : null}
          onClose={() => setPivotOpen(false)}
          onApply={applyPivot}
        />
      </div>
      <div className="sheet-grid" ref={gridRef}>
        <div className="univer-host sheet-container" ref={hostRef} />
        <div className="chart-layer">
          {nativeSheet && nativeSheet.anchors.length + nativeSheet.comments.length > 0 ? (
            <NativeDrawings
              anchors={nativeSheet.anchors}
              comments={nativeSheet.comments}
              skeleton={nativeSkeleton}
              revision={nativeTick}
            />
          ) : null}
          {visibleImages.map((image) => (
            <ImageCard
              key={image.id}
              image={image}
              onMove={moveImage}
              onResize={resizeImage}
              onPatch={patchImage}
              onRaise={raiseImage}
              onDelete={deleteImage}
            />
          ))}
          {visibleCharts.map(({ chart, data }) => (
            <ChartCard key={chart.id} chart={chart} data={data} onMove={moveChart} onDelete={deleteChart} onToggleValues={toggleChartValues} />
          ))}
          {chartOpen ? (
            <ChartStudio
              type={chartType}
              title={chartTitle}
              range={chartRange}
              data={studioData}
              error={chartError}
              showValues={chartShowValues}
              onShowValues={setChartShowValues}
              onType={(next) => {
                setChartType(next);
                if (!chartTitleTouched) {
                  setChartTitle(`${CHART_TYPE_LABEL[next]} · ${activeSheetName || "Sheet"}`);
                }
              }}
              onTitle={(value) => {
                setChartTitle(value);
                setChartTitleTouched(true);
              }}
              onRange={(value) => {
                setChartRange(value);
                setChartError("");
              }}
              onUseSelection={useSelectionForChart}
              onInsert={insertChart}
              onClose={() => {
                setChartOpen(false);
                setChartError("");
              }}
            />
          ) : null}
        </div>
        {commentOpen ? (
          <CommentPanel
            sheetName={activeSheetName}
            comments={comments}
            activeRow={activeRow}
            activeColumn={activeColumn}
            onCreate={addComment}
            onUpdate={patchComment}
            onDelete={deleteComment}
            onJump={jumpComment}
            onClose={() => setCommentOpen(false)}
          />
        ) : null}
        {loading && (
          <div className="sheet-loading">
            <div className="sheet-loading-inner">
              <span className="spinner" />
              {loadingText}
            </div>
          </div>
        )}
      </div>
      <div className="sheet-tabs">
        <div className="tab-strip">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              className={`sheet-tab${tab.id === activeTab ? " active" : ""}`}
              onClick={() => activateTab(tab.id)}
              title={tab.name}
            >
              {tab.name}
            </button>
          ))}
        </div>
        <button className="tab-add" onClick={addSheet} title="新建工作表">
          +
        </button>
        {selectionStats ? (
          <div className="selection-stats" aria-label="选区统计">
            <span>选区 {selectionStats.rows}×{selectionStats.columns}</span>
            <span>非空 {selectionStats.filled}</span>
            <span>数字 {selectionStats.numbers}</span>
            {selectionStats.numbers > 0 ? (
              <>
                <span>求和 {selectionStats.sum.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}</span>
                <span>平均 {(selectionStats.average ?? 0).toLocaleString("zh-CN", { maximumFractionDigits: 2 })}</span>
                {selectionStats.max !== null ? (
                  <span>最大 {selectionStats.max.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}</span>
                ) : null}
                {selectionStats.min !== null ? (
                  <span>最小 {selectionStats.min.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}</span>
                ) : null}
              </>
            ) : null}
            <button
              className="stats-copy"
              onClick={async () => {
                const format = (value: number) => value.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
                const parts = [
                  `选区 ${selectionStats.rows}×${selectionStats.columns}`,
                  `非空 ${selectionStats.filled}`,
                  `数字 ${selectionStats.numbers}`,
                ];
                if (selectionStats.numbers > 0) {
                  parts.push(`求和 ${format(selectionStats.sum)}`, `平均 ${format(selectionStats.average ?? 0)}`);
                  if (selectionStats.max !== null && selectionStats.min !== null) {
                    parts.push(`最大 ${format(selectionStats.max)}`, `最小 ${format(selectionStats.min)}`);
                  }
                }
                try {
                  await copyText(parts.join(" · "));
                  setStatsCopied(true);
                  window.setTimeout(() => setStatsCopied(false), 1200);
                } catch {
                  setStatsCopied(false);
                }
              }}
              title="复制选区统计"
            >
              {statsCopied ? "已复制" : "复制"}
            </button>
            {selectionMd ? (
              <button
                className="stats-copy"
                onClick={async () => {
                  try {
                    await copyText(selectionMd);
                    setMdCopied(true);
                    window.setTimeout(() => setMdCopied(false), 1200);
                  } catch {
                    setMdCopied(false);
                  }
                }}
                title="按 Markdown 表格复制当前选区，首行当表头"
              >
                {mdCopied ? "已复制表格" : "复制表格"}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {findOpen ? (
        <div className="find-panel" role="dialog" aria-label="查找与替换">
          <div className="find-head">
            <span>查找与替换</span>
            <button
              className="find-close"
              title="关闭"
              onClick={() => {
                setFindOpen(false);
                setFindNotice("");
              }}
            >
              ×
            </button>
          </div>
          <div className="find-row">
            <input
              ref={findInputRef}
              className="find-query"
              value={findQuery}
              placeholder="要查找的内容"
              onChange={(event) => {
                setFindQuery(event.target.value);
                setFindMatches([]);
                setFindIndex(0);
                setFindNotice("");
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  setFindOpen(false);
                  return;
                }
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (event.shiftKey) stepFind(-1);
                  else if (findMatches.length) stepFind(1);
                  else runFind(findQuery, findCase);
                }
              }}
            />
            <button className="find-step" title="上一个" onClick={() => stepFind(-1)}>↑</button>
            <button className="find-step" title="下一个" onClick={() => stepFind(1)}>↓</button>
          </div>
          {findReplace ? (
            <div className="find-row">
              <input
                className="find-replacement"
                value={findReplacement}
                placeholder="替换为（可留空）"
                onChange={(event) => setFindReplacement(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setFindOpen(false);
                  }
                }}
              />
            </div>
          ) : null}
          <div className="find-meta">
            <label>
              <input
                type="checkbox"
                checked={findCase}
                onChange={(event) => {
                  const next = event.target.checked;
                  setFindCase(next);
                  if (findQuery) runFind(findQuery, next);
                }}
              />
              区分大小写
            </label>
            <span>{findNotice || (findMatches.length ? `第 ${findIndex + 1} / ${findMatches.length} 处` : "")}</span>
          </div>
          <div className="find-actions">
            {findReplace ? (
              <>
                <button className="find-primary" onClick={replaceCurrent}>替换</button>
                <button onClick={replaceAll}>全部替换</button>
              </>
            ) : null}
            <button
              className="find-more"
              onClick={() => setFindReplace((value) => !value)}
              title={findReplace ? "收起替换栏" : "展开替换栏"}
            >
              {findReplace ? "收起替换" : "替换…"}
            </button>
          </div>
          <div className="find-tip">公式单元格只查找；替换不破坏原公式。Ctrl+F / Ctrl+H。</div>
        </div>
      ) : null}
      {printOpen ? (
        <PrintStudio
          settings={printSettings}
          preview={printPreview}
          printing={printing}
          onClose={closePrint}
          onChange={updatePrintSettings}
          onApplyArea={applyPrintArea}
          onUseSelection={printUseSelection}
          onUseAll={printUseAll}
          onPrint={() => void runPrint()}
        />
      ) : null}
    </div>
  );
});
