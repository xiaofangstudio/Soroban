import JSZip from "jszip";

/**
 * 桥接导出库（LuckyExcel / ExcelJS）会留下指向“根本不存在”的部件的
 * 关系项，典型就是 WPS 兼容用的 `xl/cellimages.xml`。Excel 遇到这种悬空
 * 关系会直接拒绝打开并提示修复，所以保存前统一清一遍。
 */

const normalizePart = (path: string): string => {
  const segments: string[] = [];
  for (const segment of path.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return segments.join("/");
};

const RELS: Array<{ path: string; base: string }> = [
  { path: "_rels/.rels", base: "" },
  { path: "xl/_rels/workbook.xml.rels", base: "xl/" },
];

export async function sanitizePackageRelationships(bytes: Uint8Array): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(bytes);
  const parts = new Set(Object.keys(zip.files).filter((name) => !zip.files[name]?.dir));
  if (!parts.size) return bytes;

  let changed = false;
  const missing: string[] = [];

  for (const rel of RELS) {
    const entry = zip.file(rel.path);
    if (!entry) continue;
    const xml = await entry.async("string");
    const next = xml.replace(/<Relationship\b[^>]*\/>/g, (tag) => {
      if (/TargetMode\s*=\s*"External"/i.test(tag)) return tag;
      const match = /Target\s*=\s*"([^"]+)"/.exec(tag);
      if (!match) return tag;
      const raw = match[1];
      const part = raw.startsWith("/") ? normalizePart(raw) : normalizePart(`${rel.base}${raw}`);
      if (parts.has(part)) return tag;
      missing.push(part);
      changed = true;
      return "";
    });
    if (next !== xml) zip.file(rel.path, next);
  }

  if (changed && missing.length) {
    const typesEntry = zip.file("[Content_Types].xml");
    if (typesEntry) {
      const xml = await typesEntry.async("string");
      const next = xml.replace(/<Override\b[^>]*\/>/g, (tag) => {
        const match = /PartName\s*=\s*"\/([^"]+)"/.exec(tag);
        if (!match) return tag;
        return missing.includes(normalizePart(match[1])) ? "" : tag;
      });
      if (next !== xml) zip.file("[Content_Types].xml", next);
    }
  }

  return changed ? zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }) : bytes;
}
