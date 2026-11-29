import { useState } from "react";
import type { DefinedNameEntry } from "../lib/definedNames";
import { NAME_MAX, normalizeRef } from "../lib/definedNames";

type Props = {
  names: DefinedNameEntry[];
  onSave: (name: string, ref: string) => { ok: boolean; message: string };
  onRename: (id: string, name: string) => { ok: boolean; message: string };
  onDelete: (id: string) => { ok: boolean; message: string };
  onClose: () => void;
};

export function NameManagerPanel({ names, onSave, onRename, onDelete, onClose }: Props) {
  const [name, setName] = useState("");
  const [refText, setRefText] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [notice, setNotice] = useState("");

  const selected = names.find((item) => item.id === selectedId) ?? null;
  const nameTrim = name.trim();
  const refTrim = normalizeRef(refText);
  const canSave = nameTrim.length > 0 && refTrim.length > 0;

  const save = () => {
    const result = onSave(name, refText);
    setNotice(result.message);
    if (result.ok) {
      setName("");
      setRefText("");
    }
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
    if (!window.confirm(`确定删除名称「${selected.name}」吗？删除后引用它的公式将返回 #NAME?。`)) return;
    const result = onDelete(selected.id);
    setNotice(result.message);
    if (result.ok) {
      setSelectedId(null);
      setRenamingId(null);
    }
  };

  return (
    <div className="sl-panel" role="dialog" aria-label="名称管理器">
      <div className="ct-head">
        <strong>名称管理器</strong>
        <span className="ct-range">工作簿级</span>
        <button className="ct-close" onClick={onClose} title="关闭名称管理器">
          ×
        </button>
      </div>

      <section className="ct-section">
        <div className="ct-label">定义新名称</div>
        <div className="sl-save-row">
          <input
            className="dv-input"
            value={name}
            maxLength={NAME_MAX + 4}
            spellCheck={false}
            aria-label="名称"
            placeholder="名称（如 销售额）"
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && canSave) save();
            }}
          />
          <input
            className="dv-input"
            value={refText}
            spellCheck={false}
            aria-label="引用位置"
            placeholder="引用（A1、A1:B10、Sheet2!A1:B10）"
            onChange={(event) => setRefText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && canSave) save();
            }}
          />
          <button className="dv-apply" onClick={save} disabled={!canSave}>
            定义
          </button>
        </div>
      </section>

      <section className="ct-section">
        <div className="ct-label">已有名称（可在公式中直接使用）</div>
        {names.length === 0 ? (
          <div className="sl-empty">
            <b>名称列表为空</b>
            <small>在上方输入名称与引用位置，定义工作簿级名称。</small>
          </div>
        ) : (
          <div className="sl-list">
            {names.map((item) => (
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
                    maxLength={NAME_MAX + 4}
                    spellCheck={false}
                    aria-label="重命名"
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
                  <span className="sl-name">{item.name}</span>
                )}
                <span className="sl-ref" title={item.formulaOrRefString}>
                  {item.formulaOrRefString}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="ct-section">
        <div className="sl-actions">
          <button className="ct-action" onClick={startRename} disabled={!selected}>
            重命名
          </button>
          <button className="ct-action sl-danger" onClick={remove} disabled={!selected}>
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
