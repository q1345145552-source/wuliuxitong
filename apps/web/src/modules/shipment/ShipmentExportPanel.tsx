"use client";

import { useId, useRef, type ReactNode } from "react";

const DEFAULT_INTRO = "按下面的条件导出；条件是打开时从列表带过来的，可以改、可以清空。留空就是不限制。";

/**
 * 运单管理的导出按钮 + 条件弹窗。
 * buttonLabel / title / intro 不传就是原来的「导出 Excel」那一个；「导出核对表」（2026-12-19）用同一套弹窗、换这三样字，
 * 外面那个按钮再加个 buttonClassName（手机上藏起来，见 globals.css「导出核对表」那段）。
 */
export default function ShipmentExportPanel({ children, onOpen, buttonLabel = "导出 Excel", title = "导出运单", intro = DEFAULT_INTRO, buttonClassName }: {
  children: ReactNode;
  onOpen?: () => void;
  buttonLabel?: string;
  title?: string;
  intro?: string;
  buttonClassName?: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  return (
    <>
      <button type="button" className={buttonClassName ? `workbench-button ${buttonClassName}` : "workbench-button"} aria-haspopup="dialog" onClick={() => { onOpen?.(); dialogRef.current?.showModal(); }}>{buttonLabel}</button>
      <dialog ref={dialogRef} className="shipment-export-dialog" aria-labelledby={titleId} onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex='0']"));
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }}>
        <div className="shipment-export-dialog-heading">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="workbench-button" onClick={() => dialogRef.current?.close()} aria-label="关闭导出设置">关闭</button>
        </div>
        <p className="shipment-export-dialog-intro">{intro}</p>
        {children}
      </dialog>
    </>
  );
}
