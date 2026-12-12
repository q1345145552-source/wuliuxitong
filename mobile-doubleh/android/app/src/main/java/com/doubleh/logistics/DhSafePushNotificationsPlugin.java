package com.doubleh.logistics;

import android.Manifest;
import com.capacitorjs.plugins.pushnotifications.PushNotificationsPlugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;

/**
 * 只在没有谷歌配置的包里顶替官方推送部件（MainActivity.load 里登记）。
 * 官方的 register / unregister 一上来就取 FirebaseMessaging，Firebase 没初始化时抛异常，
 * Capacitor 会把部件方法里的异常重新抛出，App 就闪退了。这里改成告诉页面“用不了”，其余方法照旧。
 */
@CapacitorPlugin(
    name = "PushNotifications",
    permissions = @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "receive")
)
public class DhSafePushNotificationsPlugin extends PushNotificationsPlugin {

    @Override
    @PluginMethod
    public void register(PluginCall call) {
        call.unavailable(DhPushPlugin.UNAVAILABLE);
    }

    @Override
    @PluginMethod
    public void unregister(PluginCall call) {
        call.unavailable(DhPushPlugin.UNAVAILABLE);
    }
}
