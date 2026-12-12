/**
 * Double H App 手机推送的四个客户入口（2026-12-12，手机推送第 51 轮）。说明见 service.ts。
 *
 *   POST /client/push/devices/register     登记这台手机的推送地址
 *   POST /client/push/devices/unregister   注销这台手机的推送地址（退出登录时用）
 *   GET  /client/push/preferences          读自己的通知开关
 *   POST /client/push/preferences/update   改自己的通知开关（只改提到的）
 *
 * 只给客户（requireRole client，跟 client-notifications 一样）；客户和公司只从登录信息里取。
 * 返回里从不带推送地址；这个文件里不写任何日志。
 * 三个改数据的入口别的页面都看不到变化，在 realtime/topics.ts 里归到「不推」。
 */
import type { MinimalHttpApp } from "../../server";
import { fail, ok, requireRole } from "../core/http-utils";
import {
  getPushPreferences, parsePushDeviceInput, parsePushPreferencePatch, parsePushTokenOnly,
  registerPushDevice, unregisterPushDevice, updatePushPreferences,
} from "./service";

export function registerPushDeviceRoutes(app: MinimalHttpApp): void {
  app.post("/client/push/devices/register", async (req, res) => {
    const auth = requireRole(req, res, ["client"]);
    if (!auth) return;
    const parsed = parsePushDeviceInput(req.body);
    if ("error" in parsed) { fail(res, 400, "VALIDATION_ERROR", parsed.error); return; }
    await registerPushDevice({ companyId: auth.companyId, clientId: auth.userId }, parsed);
    ok(res, { ok: true });
  });

  app.post("/client/push/devices/unregister", async (req, res) => {
    const auth = requireRole(req, res, ["client"]);
    if (!auth) return;
    const parsed = parsePushTokenOnly(req.body);
    if ("error" in parsed) { fail(res, 400, "VALIDATION_ERROR", parsed.error); return; }
    // 地址不存在、或者是别人的：什么都不删，照样回成功 —— 不告诉对方这个地址存不存在
    await unregisterPushDevice({ companyId: auth.companyId, clientId: auth.userId }, parsed.token);
    ok(res, { ok: true });
  });

  app.get("/client/push/preferences", async (req, res) => {
    const auth = requireRole(req, res, ["client"]);
    if (!auth) return;
    ok(res, await getPushPreferences({ companyId: auth.companyId, clientId: auth.userId }));
  });

  app.post("/client/push/preferences/update", async (req, res) => {
    const auth = requireRole(req, res, ["client"]);
    if (!auth) return;
    const patch = parsePushPreferencePatch(req.body);
    if ("error" in patch) { fail(res, 400, "VALIDATION_ERROR", patch.error); return; }
    ok(res, await updatePushPreferences({ companyId: auth.companyId, clientId: auth.userId }, patch));
  });
}
