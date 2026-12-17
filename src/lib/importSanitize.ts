import JSZip from "jszip";

/**
 * 导入前清洗 xlsx 包。
 *
 * 现实里的 xlsx 经常带着 Excel / 其它 Office 插入的 EMF、WMF 矢量图（Windows 图元文件）。
 * 桥接解析库遇到这些二进制部件会陷进错误重试，整张表卡在骨架屏里出不来。
 * 这里把 emf / wmf 换成 1×1 透明 PNG：表格数据完全不动，图片仍由我们的原生覆盖层
 * 从原始文件里读出来显示（见 nativeView.ts），所以画面上不会掉图。
 */

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index);
  return out;
}

/** 便宜的预检：包里根本不含 emf/wmf 就直接原样返回，不额外解压一次。
 *  注意：zip 中央目录里的文件名是明文，但紧跟其后就是二进制，所以只按裸后缀判断。 */
function maybeHasMetafile(bytes: Uint8Array): boolean {
  const probe = new TextDecoder("latin1").decode(bytes);
  return /\.(emf|wmf)/i.test(probe);
}

export async function prepareWorkbookForImport(bytes: Uint8Array, name: string): Promise<Uint8Array> {
  if (!/\.(xlsx|xlsm)$/i.test(name || "")) return bytes;
  let probe = false;
  try {
    probe = maybeHasMetafile(bytes);
  } catch {
    return bytes;
  }
  if (!probe) return bytes;

  const zip = await JSZip.loadAsync(bytes);
  const renames: Array<{ from: string; to: string }> = [];
  for (const path of Object.keys(zip.files)) {
    if (zip.files[path].dir) continue;
    const lower = path.toLowerCase();
    if (!lower.startsWith("xl/media/")) continue;
    if (!lower.endsWith(".emf") && !lower.endsWith(".wmf")) continue;
    renames.push({ from: path, to: path.replace(/\.(emf|wmf)$/i, ".png") });
  }
  if (!renames.length) return bytes;

  const png = base64ToBytes(TINY_PNG_BASE64);
  const pairs = renames.map((item) => ({
    fromName: item.from.split("/").pop() ?? "",
    toName: item.to.split("/").pop() ?? "",
  }));

  for (const item of renames) {
    zip.remove(item.from);
    zip.file(item.to, png);
  }

  for (const path of Object.keys(zip.files)) {
    const lower = path.toLowerCase();
    if (!lower.endsWith(".rels")) continue;
    const entry = zip.file(path);
    if (!entry) continue;
    let text = await entry.async("string");
    let touched = false;
    for (const pair of pairs) {
      if (!pair.fromName || pair.fromName === pair.toName) continue;
      if (!text.includes(pair.fromName)) continue;
      text = text.split(pair.fromName).join(pair.toName);
      touched = true;
    }
    if (touched) zip.file(path, text);
  }

  const types = zip.file("[Content_Types].xml");
  if (types) {
    const text = await types.async("string");
    if (!/Extension="png"/i.test(text)) {
      zip.file("[Content_Types].xml", text.replace(/<Default\b/i, '<Default Extension="png" ContentType="image/png"/><Default'));
    }
  }

  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}