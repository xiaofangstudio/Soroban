import JSZip from "jszip";
import { cfStorageKey, chartStorageKey, saveCfRules, saveCharts } from "./charts";
import type { CfRuleGroup, ChartSpec } from "./charts";
import { normalizePrintSettings, printStorageKey, savePrintSettings } from "./print";
import type { PrintSettings } from "./print";
import {
  commentStorageKey,
  imageStorageKey,
  normalizeComments,
  normalizeImages,
  saveComments,
  saveImages,
} from "./annotations";
import type { CellComment, SheetImage } from "./annotations";
import { normalizeNamedStyles, saveNamedStyles, styleStorageKey } from "./namedStyles";
import type { NamedCellStyle } from "./namedStyles";

export type WorkbookMeta = {
  version: 1;
  charts: ChartSpec[];
  cf: CfRuleGroup[];
  print: PrintSettings;
  comments: CellComment[];
  images: SheetImage[];
  styles: NamedCellStyle[];
};

const PROPERTY_NAME = "SorobanData";
const CUSTOM_PART = "docProps/custom.xml";
/**
 * 元数据真正的落脚点。以前塞在 docProps/custom.xml 的自定义属性里，
 * 但 Excel 对自定义属性值有 255 字符硬上限，超了就直接判定文件损坏拒绝打开。
 * 改成独立的 xl/soroban.xml 部件，不再受长度限制。
 */
const META_PART = "xl/soroban.xml";
const META_NS = "https://papyra.app/soroban/1";

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function unescapeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function decodeBase64(text: string): string {
  const binary = atob(text.replace(/\s+/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function normalizeMeta(input: unknown): WorkbookMeta | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Partial<WorkbookMeta>;
  const charts = Array.isArray(raw.charts) ? raw.charts.filter((item) => item && typeof item.range === "string") : [];
  const cf = Array.isArray(raw.cf)
    ? raw.cf.filter((group) => group && typeof group.sheetName === "string" && Array.isArray(group.rules))
    : [];
  const print = normalizePrintSettings(raw.print && typeof raw.print === "object" ? raw.print : {});
  return {
    version: 1,
    charts,
    cf,
    print,
    comments: normalizeComments(raw.comments),
    images: normalizeImages(raw.images),
    styles: normalizeNamedStyles(raw.styles),
  };
}

export async function readWorkbookMeta(bytes: Uint8Array): Promise<WorkbookMeta | null> {
  try {
    const zip = await JSZip.loadAsync(bytes);
    const part = zip.file(META_PART);
    if (part) {
      const xml = await part.async("string");
      const body = /<sorobanMeta\b[^>]*>([\s\S]*?)<\/sorobanMeta>/.exec(xml)?.[1];
      if (body) {
        const json = decodeBase64(unescapeXml(body.trim()));
        const meta = normalizeMeta(JSON.parse(json));
        if (meta) return meta;
      }
    }
    // 兼容旧文件：早期版本把 base64 塞在自定义属性里
    const legacy = zip.file(CUSTOM_PART);
    if (!legacy) return null;
    const xml = await legacy.async("string");
    const property = xml.match(
      new RegExp(`<Property\\b(?=[^>]*\\bname="${PROPERTY_NAME}")[^>]*>([\\s\\S]*?)</Property>`),
    );
    if (!property) return null;
    const value = property[1].match(/<vt:lpwstr>([\s\S]*?)<\/vt:lpwstr>/);
    if (!value) return null;
    const json = decodeBase64(unescapeXml(value[1]));
    return normalizeMeta(JSON.parse(json));
  } catch {
    return null;
  }
}

/** 把旧的 SorobanData 自定义属性从 docProps/custom.xml 里摘掉，空壳部件一并清掉 */
function stripLegacyProperty(xml: string): string {
  return xml.replace(
    new RegExp(`<Property\\b(?=[^>]*\\bname="${PROPERTY_NAME}")[^>]*>[\\s\\S]*?</Property>`, "g"),
    "",
  );
}

export async function embedWorkbookMeta(
  bytes: Uint8Array,
  meta: WorkbookMeta,
  previousBytes?: Uint8Array,
): Promise<Uint8Array> {
  try {
    const zip = await JSZip.loadAsync(bytes);
    const json = JSON.stringify(meta);
    const encoded = encodeBase64(json);

    zip.file(
      META_PART,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sorobanMeta xmlns="${META_NS}" version="1">${escapeXml(
        encoded,
      )}</sorobanMeta>`,
    );

    // 旧版本留下的超大自定义属性会让 Excel 直接判定文件损坏，顺手清掉
    const custom = zip.file(CUSTOM_PART);
    if (custom) {
      const xml = await custom.async("string");
      if (xml.includes(`name="${PROPERTY_NAME}"`)) {
        const stripped = stripLegacyProperty(xml);
        const remaining = [...stripped.matchAll(/<Property\b/g)].length;
        if (remaining === 0) {
          zip.remove(CUSTOM_PART);
          const types = zip.file("[Content_Types].xml");
          if (types) {
            let typeXml = await types.async("string");
            typeXml = typeXml.replace(
              new RegExp(`<Override\\b[^>]*PartName="/${CUSTOM_PART}"[^>]*/>`, "g"),
              "",
            );
            zip.file("[Content_Types].xml", typeXml);
          }
          const rels = zip.file("_rels/.rels");
          if (rels) {
            let relXml = await rels.async("string");
            relXml = relXml.replace(
              new RegExp(`<Relationship\\b[^>]*Target="[^"]*${CUSTOM_PART}"[^>]*/>`, "g"),
              "",
            );
            zip.file("_rels/.rels", relXml);
          }
        } else {
          zip.file(CUSTOM_PART, stripped);
        }
      }
    }

    return await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  } catch (error) {
    throw new Error(`写入 xlsx 元数据失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

export function hydrateWorkbookMeta(path: string | null, name: string, meta: WorkbookMeta): void {
  saveCharts(chartStorageKey(path, name), meta.charts);
  saveCfRules(cfStorageKey(path, name), meta.cf);
  savePrintSettings(printStorageKey(path, name), meta.print);
  saveComments(commentStorageKey(path, name), meta.comments);
  saveImages(imageStorageKey(path, name), meta.images);
  saveNamedStyles(styleStorageKey(path, name), meta.styles);
}
