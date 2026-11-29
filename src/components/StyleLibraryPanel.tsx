import { useState } from "react";
import type { NamedCellStyle } from "../lib/namedStyles";
import { STYLE_NAME_MAX, validateStyleName } from "../lib/namedStyles";

type Props = {
  styles: NamedCellStyle[];
  rangeA1: string;
  hasSelection: boolean;
  onSave: (name: string) => { ok: boolean; message: string };
  onApply: (id: string) => { ok: boolean; message: string };
  onRename: (id: string, name: string) => { ok: boolean; message: string };
  onDelete: (id: string) => { ok: boolean; message: string };
  onClose: () => void;
};

function SnapshotPreview({ style }: { style: NamedCellStyle["style"] }) {
  const marks: string[] = [];
  if (style.bold) marks.push("B");
  if (style.italic) marks.push("I");
  if (style.underline) marks.push("U");
  if (style.strike) marks.push("S");
  return (
    <span className="sl-preview">
      <span className="sl-preview-marks">
        {marks.length > 0 ? marks.join(" ") : "—"}
      </span>
      <span className="sl-preview-chip" style={{ background: style.fill || "#ffffff" }} title={`填充 ${style.fill || "无"}`} />
      <span className="sl-preview-chip font" style={{ color: style.fontColor }} title={`字色 ${style.fontColor}`}>A</span>
      <span className="sl-preview-num">{style.numberFormat}</span>
    </span>
  );
}

export function StyleLibraryPanel({ styles, rangeA1, hasSelection, onSave, onApply, onRename, onDelete, onClose }: Props) {
  const [name, setName] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [notice, setNotice] = useState("");

  const selected = styles.find((item) => item.id === selectedId) ?? null;
  const nameTrim = name.trim();
  const nameValid = nameTrim.length > 0 && nameTrim.length <= STYLE_NAME_MAX;

  const save = () => {
    const result = onSave(name);
    setNotice(result.message);
    if (result.ok) setName("");
  };

  const apply = () => {
    if (!selected) return;
    const result = onApply(selected.id);
    setNotice(result.message);
  };

  const startRename = () => {
    if (!selected) return;
    setRenamingId(selected.id);
    setRenameValue(selected.name);
  };

  const commitRename = () => {
    if (!selected || !renamingId) return;
    const result = onRename(renamingId, renameValue);
    setNotice(result.message);
    if (result.ok) {
      setRenamingId(null);
      setRenameValue("");
    }
  };

  const remove = () => {
    if (!selected) return;
    if (!window.confirm(`确定删除样式「${selected.name}」吗？此操作不可撤销。`)) return;
    const result = onDelete(selected.id);
    setNotice(result.message);
    if (result.ok) {
      setSelectedId(null);
      setRenamingId(null);
    }
  };

  return (
    <div className="sl-panel" role="dialog" aria-label="命名样式库">
      <div className="ct-head">
        <strong>命名样式库</strong>
        <span className="ct-range">{rangeA1}</span>
        <button className="ct-close" onClick={onClose} title="关闭样式库">
          ×
        </button>
      </div>

      <section className="ct-section">
        <div className="ct-label">把当前选区格式存为样式</div>
        <div className="sl-save-row">
          <input
            className="dv-input"
            value={name}
            maxLength={STYLE_NAME_MAX + 4}
            spellCheck={false}
            aria-label="样式名称"
            placeholder={`样式名称（最多 ${STYLE_NAME_MAX} 字）`}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && nameValid) save();
            }}
          />
          <button className="dv-apply" onClick={save} disabled={!nameValid || !hasSelection}>
            新建样式
          </button>
        </div>
        {!hasSelection ? <div className="ct-hint">未选中区域时不能保存新样式。</div> : null}
      </section>

      <section className="ct-section">
        <div className="ct-label">已有样式（可跨工作表套用）</div>
        {styles.length === 0 ? (
          <div className="sl-empty">
            <b>样式库为空</b>
            <small>选中一段带格式的单元格，在上方保存为命名样式。</small>
          </div>
        ) : (
          <div className="sl-list">
            {styles.map((item) => (
              <div
                key={item.id}
                className={`sl-item${selectedId === item.id ? " active" : ""}`}
                onClick={() => {
                  setSelectedId(item.id);
                  setRenamingId(null);
                }}
              >
                {renamingId === item.id ? (
                  <input
                    className="dv-input sl-rename-input"
                    value={renameValue}
                    maxLength={STYLE_NAME_MAX + 4}
                    spellCheck={false}
                    aria-label="重命名样式"
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) => setRenameValue(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") commitRename();
                      if (event.key === "Escape") {
                        setRenamingId(null);
                        setRenameValue("");
                      }
                    }}
                  />
                ) : (
                  <span className="sl-name">
                    {item.name}
                    {item.builtin ? <span className="sl-builtin">内置</span> : null}
                  </span>
                )}
                <SnapshotPreview style={item.style} />
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="ct-section">
        <div className="sl-actions">
          <button className="ct-action" onClick={apply} disabled={!selected || !hasSelection}>
            套用
          </button>
          <button className="ct-action" onClick={startRename} disabled={!selected || selected.builtin}>
            重命名
          </button>
          <button className="ct-action sl-danger" onClick={remove} disabled={!selected || selected.builtin}>
            删除
          </button>
        </div>
        {renamingId ? (
          <div className="sl-rename-row">
            <button className="dv-apply" onClick={commitRename} disabled={!renameValue.trim()}>
              保存改名
            </button>
            <button className="ct-action" onClick={() => { setRenamingId(null); setRenameValue(""); }}>
              取消
            </button>
          </div>
        ) : null}
        {notice ? <div className={`dv-notice${notice.startsWith("已") ? " ok" : ""}`}>{notice}</div> : null}
      </section>
    </div>
  );
}
