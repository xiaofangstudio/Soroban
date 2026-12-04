import JSZip from "jszip";

/**
 * 名称管理器（definedNames，1.4.0）。
 *
 * 名称作用域为工作簿级；引用支持单元格（A1）、区域（A1:B10）、跨工作表（Sheet2!A1:B10）。
 * 持久化走标准 OOXML `xl/workbook.xml` 的 `<definedNames>` 部件，不使用自定义后缀或旁挂文件。
 */

export type DefinedNameEntry = {
  id: string;
  name: string;
  formulaOrRefString: string;
  comment?: string;
  /** 工作簿级留空；保留字段以便日后扩展工作表级作用域。 */
  localSheetId?: string;
};

export const NAME_MAX = 255;

function unescapeXml(text: string): string {
  return text
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** A1 样式单元格地址（含可选 `$`），如 A1、$B$12、AB9。 */
const A1_REF = /^\$?[A-Za-z]{1,3}\$?\d{1,7}$/;
/** R1C1 样式单元格地址，如 R1C1、R3C12。 */
const R1C1_REF = /^R\$?\d+\$?C\$?\d+$/i;
/** 合法引用：可选 `'工作表'!` 前缀 + 单元格 / 区域。 */
const REF_PATTERN =
  /^(?:(?:'[^']+'|[^!'\s]+)!)?\$?[A-Za-z]{1,3}\$?\d{1,7}(?::\$?[A-Za-z]{1,3}\$?\d{1,7})?$/;

/** 名称首字符：字母、下划线或中文。 */
const NAME_FIRST = /[A-Za-z_\u4e00-\u9fff]/;
/** 名称其余字符：字母、数字、下划线、点、中文。 */
const NAME_CHAR = /[A-Za-z0-9_\u4e00-\u9fff.]/;

export function makeDefinedNameId(): string {
  return `dn-${Date.now()}-${Math.floor(Math.random() * 9999)}`;
}

/** 规范化引用：去掉前导 `=`、去除 `$` 与首尾空白。 */
export function normalizeRef(raw: string): string {
  return raw.trim().replace(/^=/, "").replaceAll("$", "").trim();
}

/** 引用合法性：单元格 / 区域 / 跨工作表引用，或由名称、引用、数字与运算符组成的表达式。 */
export function validateDefinedNameRef(raw: string): { ok: boolean; message: string; ref: string } {
  const ref = normalizeRef(raw);
  if (!ref) return { ok: false, message: "引用不能为空", ref };
  if (REF_PATTERN.test(ref)) return { ok: true, message: "", ref };
  // 表达式型定义（名称引用名称）：仅允许标识符、单元格/区域引用、数字与算术/比较运算符。
  const expr = ref.replace(/'[^']*'!/g, "").replace(/[A-Za-z0-9_\u4e00-\u9fff.$:()+\-*/<>=,&\s]/g, "");
  if (expr.length === 0 && /[+\-*/<>=()]/.test(ref)) return { ok: true, message: "", ref };
  return { ok: false, message: "引用须为单元格（A1）、区域（A1:B10）、跨工作表（Sheet2!A1:B10）或名称表达式", ref };
}

/**
 * 名称合法性与冲突校验，在确认前拦截：
 * 空名 / 超长 / 与单元格地址冲突 / 数字开头 / 非法字符 / 重名（大小写不敏感）。
 */
export function validateDefinedNameName(
  raw: string,
  existing: string[],
): { ok: boolean; message: string; trimmed: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, message: "名称不能为空", trimmed };
  if (trimmed.length > NAME_MAX) return { ok: false, message: `名称不能超过 ${NAME_MAX} 个字符`, trimmed };
  if (A1_REF.test(trimmed) || R1C1_REF.test(trimmed)) {
    return { ok: false, message: "名称不能与单元格引用（如 A1、R1C1）重名", trimmed };
  }
  if (/^\d/.test(trimmed)) {
    return { ok: false, message: "名称不能以数字开头", trimmed };
  }
  if (!NAME_FIRST.test(trimmed[0])) {
    return { ok: false, message: "名称须以字母、下划线或中文开头", trimmed };
  }
  for (const char of trimmed.slice(1)) {
    if (!NAME_CHAR.test(char)) {
      return { ok: false, message: `名称包含非法字符「${char}」（空格、!、:、- 等不允许）`, trimmed };
    }
  }
  if (existing.some((item) => item.trim().toLowerCase() === trimmed.toLowerCase())) {
    return { ok: false, message: "名称已存在（大小写不敏感）", trimmed };
  }
  return { ok: true, message: "", trimmed };
}

function definedNamesXml(names: DefinedNameEntry[]): string {
  if (names.length === 0) return "";
  const entries = names.map((item) => {
    const attrs = [`name="${escapeXml(item.name)}"`];
    if (item.localSheetId) attrs.push(`localSheetId="${escapeXml(item.localSheetId)}"`);
    if (item.comment) attrs.push(`comment="${escapeXml(item.comment)}"`);
    return `<definedName ${attrs.join(" ")}>${escapeXml(item.formulaOrRefString)}</definedName>`;
  });
  return `<definedNames count="${entries.length}">${entries.join("")}</definedNames>`;
}

/** 把 `<definedNames>` 块插到 workbook.xml 的合规位置（sheets 之后、calcPr / extLst 等之前）。 */
function insertDefinedNamesXml(xml: string, block: string): string {
  const clean = xml.replace(/<definedNames[\s\S]*?<\/definedNames>/, "");
  const sheetsClose = clean.match(/<\/sheets>/);
  if (sheetsClose && sheetsClose.index !== undefined) {
    const anchor = sheetsClose.index + sheetsClose[0].length;
    return `${clean.slice(0, anchor)}${block}${clean.slice(anchor)}`;
  }
  const laterAnchor = clean.search(
    /<(functionGroups|externalReferences|calcPr|oleSize|customWorkbookViews|pivotCaches|smartTagPr|smartTagTypes|webPublishing|fileRecoveryPr|webPublishItems|extLst)\b/,
  );
  if (laterAnchor >= 0) return `${clean.slice(0, laterAnchor)}${block}${clean.slice(laterAnchor)}`;
  return clean.replace(/<\/workbook>/, `${block}</workbook>`);
}

export async function readDefinedNames(bytes: Uint8Array): Promise<DefinedNameEntry[]> {
  try {
    const zip = await JSZip.loadAsync(bytes);
    const entry = zip.file("xl/workbook.xml");
    if (!entry) return [];
    const xml = await entry.async("string");
    const block = xml.match(/<definedNames[^>]*>([\s\S]*?)<\/definedNames>/);
    if (!block) return [];
    const result: DefinedNameEntry[] = [];
    for (const tag of block[1].matchAll(/<definedName([^>]*)>([\s\S]*?)<\/definedName>/g)) {
      const head = tag[1];
      const name = head.match(/name="([^"]*)"/)?.[1];
      const localSheetId = head.match(/localSheetId="([^"]*)"/)?.[1];
      const comment = head.match(/comment="([^"]*)"/)?.[1];
      const ref = unescapeXml(tag[2].trim());
      if (!name || !ref) continue;
      result.push({
        id: makeDefinedNameId(),
        name: unescapeXml(name),
        formulaOrRefString: ref,
        localSheetId: localSheetId ? unescapeXml(localSheetId) : undefined,
        comment: comment ? unescapeXml(comment) : undefined,
      });
    }
    return result;
  } catch {
    return [];
  }
}

export async function writeDefinedNames(
  bytes: Uint8Array,
  names: DefinedNameEntry[],
): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(bytes);
  const entry = zip.file("xl/workbook.xml");
  if (!entry) return bytes;
  const xml = await entry.async("string");
  const block = definedNamesXml(names);
  zip.file("xl/workbook.xml", insertDefinedNamesXml(xml, block));
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

/** 标识符字符（与名称字符集一致）。 */
const IDENT_CHAR = /[A-Za-z0-9_\u4e00-\u9fff.]/;
/** 表达式运算符（用于判断嵌套结果是否需要加括号）。 */
const EXPR_OP = /[+\-*/<>=(),:]/;

export type ExpandResult = { formula: string; circular: boolean };

/** 扫描公式，对每个标识符整词回调；跳过双引号字符串内的文本。 */
function scanIdentifiers(formula: string, cb: (token: string, start: number, end: number) => void) {
  let i = 0;
  const n = formula.length;
  let inString = false;
  while (i < n) {
    const ch = formula[i];
    if (ch === '"') {
      inString = !inString;
      i += 1;
      continue;
    }
    if (inString) {
      i += 1;
      continue;
    }
    if (IDENT_CHAR.test(ch)) {
      let j = i;
      while (j < n && IDENT_CHAR.test(formula[j])) j += 1;
      cb(formula.slice(i, j), i, j);
      i = j;
      continue;
    }
    i += 1;
  }
}

function expandExpr(expr: string, map: Map<string, DefinedNameEntry>, visited: Set<string>): ExpandResult {
  let circular = false;
  let out = "";
  let i = 0;
  const n = expr.length;
  let inString = false;
  while (i < n) {
    const ch = expr[i];
    if (ch === '"') {
      inString = !inString;
      out += ch;
      i += 1;
      continue;
    }
    if (inString) {
      out += ch;
      i += 1;
      continue;
    }
    if (IDENT_CHAR.test(ch)) {
      let j = i;
      while (j < n && IDENT_CHAR.test(expr[j])) j += 1;
      const token = expr.slice(i, j);
      const entry = map.get(token.toLowerCase());
      if (entry) {
        const key = entry.name.toLowerCase();
        if (visited.has(key)) {
          return { formula: "#CIRC!", circular: true };
        }
        const next = new Set(visited);
        next.add(key);
        const inner = expandExpr(entry.formulaOrRefString, map, next);
        if (inner.circular) return { formula: "#CIRC!", circular: true };
        const ref = inner.formula.startsWith("=") ? inner.formula.slice(1) : inner.formula;
        out += EXPR_OP.test(ref) ? `(${ref})` : ref;
      } else {
        out += token;
      }
      i = j;
      continue;
    }
    out += ch;
    i += 1;
  }
  return { formula: out, circular };
}

/**
 * 把公式中引用的已定义名称递归展开到叶子引用，再交给现有公式引擎求值。
 * - 跳过双引号字符串；整词、大小写不敏感匹配；
 * - 名称可引用名称，递归到叶子；检测到循环引用返回 `#CIRC!`；
 * - 未注册的令牌原样保留。
 */
export function expandNamesInFormula(formula: string, names: DefinedNameEntry[]): ExpandResult {
  if (!formula) return { formula, circular: false };
  const map = new Map<string, DefinedNameEntry>();
  for (const item of names) map.set(item.name.toLowerCase(), item);
  if (map.size === 0) return { formula, circular: false };
  return expandExpr(formula, map, new Set());
}

/** 公式是否引用了指定名称（整词、大小写不敏感）。 */
export function formulaReferencesName(formula: string, name: string): boolean {
  if (!formula || !name) return false;
  const lower = name.toLowerCase();
  let hit = false;
  scanIdentifiers(formula, (token) => {
    if (token.toLowerCase() === lower) hit = true;
  });
  return hit;
}

/** 把公式里的旧名称整词替换为新名称（用于重命名后按侧记重提）。 */
export function replaceNameInFormula(formula: string, oldName: string, newName: string): string {
  if (!formula || !oldName || !newName) return formula;
  const lower = oldName.toLowerCase();
  let out = "";
  let i = 0;
  const n = formula.length;
  let inString = false;
  while (i < n) {
    const ch = formula[i];
    if (ch === '"') {
      inString = !inString;
      out += ch;
      i += 1;
      continue;
    }
    if (inString) {
      out += ch;
      i += 1;
      continue;
    }
    if (IDENT_CHAR.test(ch)) {
      let j = i;
      while (j < n && IDENT_CHAR.test(formula[j])) j += 1;
      const token = formula.slice(i, j);
      out += token.toLowerCase() === lower ? newName : token;
      i = j;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}
