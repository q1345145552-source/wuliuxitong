"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { inquiryPath } from "../../sourcing-orders-data";
import { useLanguage } from "../../language-provider";
import { fill } from "../../clearance-data";
import { ChatImageError, prepareChatImage, type ChatImage } from "../../messages/chat-image";
import { failure, findProducts, limitText, qtyProblem } from "../../sourcing-data";
import type { MessageKey } from "../../i18n";
import s from "../../clearance/clearance.module.css";
import styles from "../sourcing.module.css";

export default function FindPage() {
  const { t } = useLanguage();
  const [images, setImages] = useState<ChatImage[]>([]);
  const [description, setDescription] = useState("");
  const [qty, setQty] = useState("");
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState("");
  const lock = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  const issue = qty ? qtyProblem(qty, 1) : null;
  const ready = images.length > 0 && description.trim() && !issue && !busy && !sent;

  async function add(files: File[]) {
    if (lock.current || !files.length) return;
    if (images.length + files.length > 9) return setError("sourceLimit");
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      // Decode one photo at a time so a full selection fits in a phone WebView.
      const added: ChatImage[] = [];
      for (const file of files) {
        const image = await prepareChatImage(file);
        if (image.base64.length > Math.ceil(2 * 1024 * 1024 / 3) * 4) return setError("sourceLarge");
        added.push(image);
      }
      setImages([...images, ...added]);
    } catch (e) {
      setError(e instanceof ChatImageError ? e.key : "chatImageInvalid");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function submit() {
    if (lock.current || !ready) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      const { item } = await findProducts(images, description, qty);
      setSent(item.id);
      setImages([]);
    } catch (e) {
      setError(failure(e).key);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  if (sent) return <main className={s.content}>
    <section role="status" className={s.empty}>
      <h2>{t("sourceDone")}</h2>
      <Link href={inquiryPath(sent)} className={`${s.primaryButton} ${styles.openChat}`}>{t("sourceOpenChat")}</Link>
    </section>
  </main>;
  return <main className={s.content}>
    <form className={styles.form} noValidate onSubmit={event => { event.preventDefault(); void submit(); }}>
      <input hidden type="file" accept="image/*" multiple ref={picker} disabled={busy} onChange={event => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = "";
        void add(files);
      }} />
      <button type="button" className={s.secondaryButton} disabled={busy || images.length === 9}
        onClick={() => picker.current?.click()}>{t("sourcePhotos")} · {images.length}/9</button>
      {!!images.length && <div className={styles.photos}>{images.map((image, i) =>
        <div key={i}><img alt="" src={`data:${image.mime};base64,${image.base64}`} />
          <button type="button" aria-label={fill(t("sourceRemove"), { n: i + 1 })} disabled={busy} onClick={() => {
            setImages(images.filter((_, index) => index !== i));
            setError(null);
          }}>×</button></div>)}</div>}
      <label>{t("sourceDescription")}
        <textarea rows={5} required aria-describedby="remaining" value={description} disabled={busy}
          onChange={event => setDescription(limitText(event.target.value))} />
      </label>
      <span id="remaining" className={s.meta}>{fill(t("sourceRemaining"), { n: 1000 - [...description].length })}</span>
      <label>{t("sourceQuantity")}
        <input inputMode="numeric" value={qty} disabled={busy} aria-invalid={!!issue}
          onChange={event => setQty(event.target.value.replace(/\D/g, ""))} />
      </label>
      {(issue || error) && <p role="alert" className={s.buyNote}>{t(issue ?? error!)}</p>}
      <button type="submit" className={s.submit} disabled={!ready} aria-busy={busy}>{t("clearanceConfirmSubmit")}</button>
    </form>
  </main>;
}
