"use client";
import { useLayoutEffect, type FormEvent, type RefObject } from "react";
import type { ChatRef } from "../chat";
import { useLanguage } from "../language-provider";
import type { ChatImage } from "./chat-image";
import { ShipmentCard } from "./attachments";
import { chatInputTouchCancel, chatInputTouchEnd, chatInputTouchStart } from "./chat-viewport";
import s from "./messages.module.css";

/** Five lines of 22px text plus 8px top/bottom padding and a 1px border (see .input in messages.module.css). */
export const COMPOSER_MAX_HEIGHT = 5 * 22 + 16 + 2;

export function composerHasContent(input: string, image?: ChatImage, shipment?: ChatRef) {
  return input.trim().length > 0 || Boolean(image) || Boolean(shipment);
}

/** One line by default, grows with the text, stops at five lines and then scrolls inside. */
export function fitComposer(node: Pick<HTMLTextAreaElement, "scrollHeight" | "style"> & { form?: { offsetHeight: number; style: { minHeight: string } } | null }) {
  // Hold the bar's height while measuring: collapsing the box for a moment would let the message list grow,
  // clamp its scroll position and lose "stay at the newest message".
  const form = node.form;
  if (form) form.style.minHeight = `${form.offsetHeight}px`;
  node.style.height = "auto";
  const height = Math.min(node.scrollHeight + 2, COMPOSER_MAX_HEIGHT);
  node.style.height = `${height}px`;
  node.style.overflowY = node.scrollHeight + 2 > COMPOSER_MAX_HEIGHT ? "auto" : "hidden";
  if (form) form.style.minHeight = "";
}

const icon = { width: 24, height: 24, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, focusable: "false" } as const;
export function ShipmentIcon() {
  return <svg {...icon}><path d="M12 5v14M5 12h14" /></svg>;
}
export function CameraIcon() {
  return <svg {...icon}><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2.2l1.5-2h5.6l1.5 2h2.2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z" /><circle cx="12" cy="13" r="3.4" /></svg>;
}
export function GalleryIcon() {
  return <svg {...icon}><rect x="4" y="5" width="16" height="14" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="m4.5 17 4.5-4.5 3.5 3.5 2.5-2.5 4.5 4.5" /></svg>;
}
export function SendIcon() {
  return <svg {...icon} strokeWidth={1.8}><path d="M20.5 3.5 10.5 13.5" /><path d="M20.5 3.5 14 20.5l-3.5-7-7-3.5z" fill="currentColor" fillOpacity=".18" /></svg>;
}

type Props = {
  textarea: RefObject<HTMLTextAreaElement | null>;
  input: string;
  setInput: (value: string) => void;
  image?: ChatImage;
  gif: boolean;
  shipment?: ChatRef;
  preparing: boolean;
  submit: (event: FormEvent<HTMLFormElement>) => void;
  /** Leave out where no shipment can be linked (clearance inquiry chats, round 76): the button is not shown. */
  linkShipment?: () => void;
  openCamera: () => void;
  openGallery: () => void;
  removeImage: () => void;
  removeShipment: () => void;
  focused: () => void;
};

export function ChatComposer({ textarea, input, setInput, image, gif, shipment, preparing, submit, linkShipment, openCamera, openGallery, removeImage, removeShipment, focused }: Props) {
  const { t } = useLanguage();
  // Before paint, so a new line or a cleared box never shows at the old height for a frame.
  useLayoutEffect(() => { if (textarea.current) fitComposer(textarea.current); }, [input, textarea]);
  const ready = composerHasContent(input, image, shipment);
  // The input's touch handlers: on iPhone a tap focuses it without WebKit scrolling the whole page up first
  // (chat-viewport.ts, round 80); elsewhere they leave the touch alone.
  return <form className={s.composer} onSubmit={submit}>
    {preparing && <p role="status" className={s.note}>{t("chatPreparing")}</p>}
    {(image || shipment) && <section className={s.draft} aria-label={t("chatAttachments")}>
      {image && <div><img className={s.preview} src={`data:${image.mime};base64,${image.base64}`} alt={t("chatCargoPhoto")} />{gif && <p className={s.note}>{t("chatGifStill")}</p>}<button type="button" onClick={removeImage}>{t("chatRemoveImage")}</button></div>}
      {shipment && <div><ShipmentCard shipment={shipment} link={false} /><button type="button" onClick={removeShipment}>{t("chatRemoveRef")}</button></div>}
    </section>}
    <div className={s.bar}>
      {linkShipment && <button type="button" className={s.tool} disabled={preparing} aria-label={t("linkShipment")} onClick={linkShipment}><ShipmentIcon /></button>}
      <button type="button" className={s.tool} disabled={preparing} aria-label={t("chatCamera")} onClick={openCamera}><CameraIcon /></button>
      <button type="button" className={s.tool} disabled={preparing} aria-label={t("chatGallery")} onClick={openGallery}><GalleryIcon /></button>
      <label htmlFor="chat-input" className={s.visuallyHidden}>{t("chatPlaceholder")}</label>
      <textarea id="chat-input" ref={textarea} className={s.input} rows={1} value={input} placeholder={t("chatPlaceholder")} onChange={event => setInput(event.target.value)} onFocus={focused}
        onTouchStart={chatInputTouchStart} onTouchEnd={chatInputTouchEnd} onTouchCancel={chatInputTouchCancel} />
      {ready && <button type="submit" className={s.send} disabled={preparing} aria-label={t("chatSend")} onMouseDown={event => event.preventDefault()}><SendIcon /></button>}
    </div>
  </form>;
}
