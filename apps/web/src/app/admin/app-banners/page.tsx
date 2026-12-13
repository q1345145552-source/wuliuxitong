"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import {
  APP_BANNER_LINK_TARGETS,
  isAppBannerLinkTarget,
  type AppBannerLinkTarget,
} from "../../../../../../packages/shared-types/app-banner-links";
import {
  ErrorBar,
  Modal,
  StatusTag,
  btnCancel,
  btnConfirm,
  btnSmall,
  btnSmallDanger,
  tdS,
  thS,
} from "../../../components/admin/agents/agent-ui";
import {
  ADMIN_BANNER_ACCEPT,
  APP_BANNER_LINK_LABELS,
  bannerStatusSentence,
  checkBannerFile,
  movedBannerIds,
  orderByIds,
  uploadBlockedReason,
} from "../../../modules/app-banners/admin-banner-rules";
import {
  deleteAdminAppBanner,
  fetchAdminAppBanners,
  reorderAdminAppBanners,
  updateAdminAppBanner,
  uploadAdminAppBanner,
  type AdminAppBannerItem,
} from "../../../services/app-banners-admin-api";

/**
 * 系统后台「App 首页轮播图」管理页（2026-12-13，首页轮播图第 64 轮；需求见 开发队列/需求定稿_首页轮播图.md）。
 * 外壳（左边菜单、登录核验、只许管理员进）由根布局的 WorkbenchFrame 统一套上（/admin 开头只给 admin），这页不再包 RoleShell。
 *
 * 一次只做一件事：上传、上下架、改跳转、上移下移、删除、刷新共用一把锁（busyRef 当场挡连点，busy 让按钮变灰），
 * 所以连点只发一次请求，也不会两个操作互相盖掉。
 * 上下架、改跳转、上移下移先在页面上改好再发；失败就把整张列表放回点之前的样子，并提示后端给的原因。
 * 删除先弹页面里的确认框（不用浏览器自带的弹窗），确认后等后端说删好了才从列表拿掉。
 * 上传成功只把后端回的那一张接到列表最后，不再整份重拉（重拉失败不能被说成上传失败）。
 */

function errorText(e: unknown): string {
  return e instanceof Error && e.message ? e.message : "未知错误";
}

/** 图片读成 base64（不带 data: 前缀），分段转，避免大图一次展开把调用栈撑爆 */
async function fileToBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

const DESCRIPTION =
  "这里的图片会显示在 Double H App 首页中间，最多 5 张，按顺序轮播。建议尺寸 1200×600（宽是高的 2 倍），JPG、PNG 或 WebP，每张不超过 2MB。比例不对会居中裁剪。一张都没上架时，App 显示原来的默认横幅。";

export default function AdminAppBannersPage() {
  const [items, setItems] = useState<AdminAppBannerItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  /** 正在做的那件事（"" = 闲着）；按钮变灰、文字变「…中」看它 */
  const [busy, setBusy] = useState("");
  /** 当场挡连点：state 要等下一次渲染才变，两下点得快会都进来 */
  const busyRef = useRef(false);
  const [confirmDelete, setConfirmDelete] = useState<AdminAppBannerItem | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  /** 拿到锁才做，做完放锁；拿不到（正在做别的）直接不做 */
  const run = useCallback(async (tag: string, work: () => Promise<void>): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(tag);
    try {
      await work();
    } finally {
      busyRef.current = false;
      setBusy("");
    }
  }, []);

  const load = useCallback(async () => {
    await run("load", async () => {
      setLoadError("");
      try {
        setItems(await fetchAdminAppBanners());
        setLoaded(true);
      } catch (e) {
        setLoadError(`轮播图列表加载失败：${errorText(e)}`);
      }
    });
  }, [run]);
  useEffect(() => { void load(); }, [load]);

  const isBusy = busy !== "";
  const blockedReason = loaded ? uploadBlockedReason(items.length) : "列表还没加载出来，加载好了才能上传";

  function startOperation() {
    setError("");
    setToast("");
  }

  function onPickFile(e: ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const file = input.files?.[0];
    input.value = ""; // 同一个文件改完再选一次也要触发
    if (!file || busyRef.current) return;
    startOperation();
    const bad = checkBannerFile(file);
    if (bad) { setError(bad); return; }
    if (blockedReason) { setError(blockedReason); return; }
    void run("upload", async () => {
      try {
        const base64 = await fileToBase64(file);
        const item = await uploadAdminAppBanner({ mime: file.type, base64 });
        setItems((cur) => [...cur.filter((b) => b.id !== item.id), item]);
        setToast("上传好了，排在最后，现在是「已下架」；确认没问题再点「上架」");
      } catch (err) {
        setError(`上传没有成功：${errorText(err)}`);
      }
    });
  }

  function togglePublished(banner: AdminAppBannerItem) {
    if (busyRef.current) return;
    startOperation();
    const next = !banner.published;
    const before = items;
    void run(`toggle:${banner.id}`, async () => {
      setItems(before.map((b) => (b.id === banner.id ? { ...b, published: next } : b)));
      try {
        const saved = await updateAdminAppBanner({ id: banner.id, published: next });
        setItems((cur) => cur.map((b) => (b.id === saved.id ? saved : b)));
        setToast(next ? "已上架，App 首页会显示这张图" : "已下架，App 首页不再显示这张图");
      } catch (err) {
        setItems(before);
        setError(`${next ? "上架" : "下架"}没有成功：${errorText(err)}`);
      }
    });
  }

  function changeLink(banner: AdminAppBannerItem, value: string) {
    if (busyRef.current || !isAppBannerLinkTarget(value) || value === banner.linkTarget) return;
    startOperation();
    const linkTarget: AppBannerLinkTarget = value;
    const before = items;
    void run(`link:${banner.id}`, async () => {
      setItems(before.map((b) => (b.id === banner.id ? { ...b, linkTarget } : b)));
      try {
        const saved = await updateAdminAppBanner({ id: banner.id, linkTarget });
        setItems((cur) => cur.map((b) => (b.id === saved.id ? saved : b)));
        setToast(`点击跳转改成了「${APP_BANNER_LINK_LABELS[linkTarget]}」`);
      } catch (err) {
        setItems(before);
        setError(`改点击跳转没有成功：${errorText(err)}`);
      }
    });
  }

  function move(banner: AdminAppBannerItem, direction: "up" | "down") {
    if (busyRef.current) return;
    const ids = movedBannerIds(items, banner.id, direction);
    if (!ids) return;
    startOperation();
    const before = items;
    void run(`move:${banner.id}`, async () => {
      setItems(orderByIds(before, ids));
      try {
        setItems(await reorderAdminAppBanners(ids));
        setToast("顺序已调整");
      } catch (err) {
        setItems(before);
        setError(`调整顺序没有成功：${errorText(err)}`);
      }
    });
  }

  function askDelete(banner: AdminAppBannerItem) {
    if (busyRef.current) return;
    startOperation();
    setConfirmDelete(banner);
  }

  function closeConfirm() {
    if (busyRef.current) return; // 删到一半不让关，免得以为没删
    setConfirmDelete(null);
  }

  function confirmDeleteNow() {
    const banner = confirmDelete;
    if (!banner || busyRef.current) return;
    void run(`delete:${banner.id}`, async () => {
      try {
        await deleteAdminAppBanner(banner.id);
        setItems((cur) => cur.filter((b) => b.id !== banner.id));
        setToast("已删除，App 里不再显示这张图");
      } catch (err) {
        setError(`删除没有成功：${errorText(err)}`);
      } finally {
        setConfirmDelete(null);
      }
    });
  }

  return (
    <div style={{ maxWidth: "100%", padding: "20px 24px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, gap: 12, flexWrap: "wrap" }}>
        <h2 style={{ margin: 0, fontSize: 20 }}>App 首页轮播图</h2>
        <button type="button" onClick={() => void load()} disabled={isBusy} style={btnCancel}>{busy === "load" ? "加载中…" : "刷新"}</button>
      </div>

      <p style={{ fontSize: 13, color: "var(--t-body)", lineHeight: 1.7, margin: "0 0 12px", padding: "10px 14px", background: "var(--s-alt)", borderRadius: 8 }}>
        {DESCRIPTION}
      </p>

      {loaded && (
        <div data-banner-status style={{ fontSize: 15, fontWeight: 600, color: "var(--t-strong)", marginBottom: 12 }}>
          {bannerStatusSentence(items)}
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
        <button
          type="button"
          onClick={() => { if (!busyRef.current && !blockedReason) fileRef.current?.click(); }}
          disabled={isBusy || Boolean(blockedReason)}
          style={{ ...btnConfirm, opacity: isBusy || blockedReason ? 0.5 : 1, cursor: isBusy || blockedReason ? "not-allowed" : "pointer" }}
        >
          {busy === "upload" ? "上传中…" : "+ 上传图片"}
        </button>
        <input ref={fileRef} type="file" accept={ADMIN_BANNER_ACCEPT} onChange={onPickFile} style={{ display: "none" }} />
        {blockedReason && loaded ? <span style={{ fontSize: 12, color: "var(--t-muted)" }}>{blockedReason}</span> : null}
      </div>

      {toast && (
        <div role="status" onClick={() => setToast("")} style={{ cursor: "pointer", marginBottom: 12, padding: "10px 16px", background: "var(--c-green-bg)", color: "var(--c-green-deep)", borderRadius: 8, fontSize: 13 }}>{toast}</div>
      )}
      <ErrorBar message={error} />
      <ErrorBar message={loadError} />

      {!loaded ? (
        loadError ? null : <p style={{ color: "var(--t-faint)", fontSize: 14 }}>加载中…</p>
      ) : items.length === 0 ? (
        <p style={{ color: "var(--t-faint)", fontSize: 14 }}>还没有轮播图，点「+ 上传图片」传第一张。</p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="a3-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ background: "var(--s-alt)" }}>
                <th style={thS}>图片（App 里按 2:1 显示）</th>
                <th style={thS}>第几张</th>
                <th style={thS}>状态</th>
                <th style={thS}>点击跳转到</th>
                <th style={thS}>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((b, i) => (
                <tr key={b.id} data-banner-id={b.id}>
                  <td style={tdS}>
                    <div style={{ width: 200, aspectRatio: "2 / 1", borderRadius: 8, overflow: "hidden", background: "var(--s-sunken)", border: "1px solid var(--l-soft)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                      {b.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={b.imageUrl} alt={`第 ${i + 1} 张轮播图`} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                      ) : (
                        <span style={{ fontSize: 12, color: "var(--t-faint)" }}>图片地址异常</span>
                      )}
                    </div>
                  </td>
                  <td style={{ ...tdS, whiteSpace: "nowrap" }}>第 {i + 1} 张</td>
                  <td style={tdS}>{b.published ? <StatusTag tone="green">上架中</StatusTag> : <StatusTag tone="grey">已下架</StatusTag>}</td>
                  <td style={tdS}>
                    <select
                      aria-label={`第 ${i + 1} 张点击跳转到`}
                      value={b.linkTarget}
                      disabled={isBusy}
                      onChange={(e) => changeLink(b, e.target.value)}
                      style={{ padding: "5px 8px", border: "1px solid var(--l-strong)", borderRadius: 6, fontSize: 13, background: "var(--white)" }}
                    >
                      {APP_BANNER_LINK_TARGETS.map((key) => (
                        <option key={key} value={key}>{APP_BANNER_LINK_LABELS[key]}</option>
                      ))}
                    </select>
                  </td>
                  <td style={tdS}>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <button type="button" onClick={() => togglePublished(b)} disabled={isBusy} style={btnSmall}>
                        {busy === `toggle:${b.id}` ? "保存中…" : b.published ? "下架" : "上架"}
                      </button>
                      <button type="button" onClick={() => move(b, "up")} disabled={isBusy || i === 0} style={btnSmall}>上移</button>
                      <button type="button" onClick={() => move(b, "down")} disabled={isBusy || i === items.length - 1} style={btnSmall}>下移</button>
                      <button type="button" onClick={() => askDelete(b)} disabled={isBusy} style={btnSmallDanger}>删除</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {confirmDelete && (
        <Modal onClose={closeConfirm}>
          <h3 style={{ marginTop: 0 }}>删除轮播图</h3>
          <p style={{ fontSize: 14, color: "var(--t-body)", margin: "0 0 8px" }}>删除后 App 里不再显示这张图，确定删除吗？</p>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 18 }}>
            <button type="button" onClick={closeConfirm} disabled={isBusy} style={btnCancel}>取消</button>
            <button type="button" onClick={confirmDeleteNow} disabled={isBusy} style={{ ...btnConfirm, background: "var(--c-red)" }}>
              {busy.startsWith("delete:") ? "删除中…" : "确定删除"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
