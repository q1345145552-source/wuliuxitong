package com.doubleh.logistics;

import android.content.Context;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 页面用它问外壳“这台手机现在能不能用推送”（第55轮）。苹果有同名部件（DhPushPlugin.swift）。
 * 安卓的推送靠谷歌配置文件 android/app/google-services.json：打包时没有它，包里就没有 google_app_id
 * 这条资源，Firebase 不会初始化，推送用不了。
 */
@CapacitorPlugin(name = "DhPush")
public class DhPushPlugin extends Plugin {

    static final String UNAVAILABLE = "no-google-config";

    /** 谷歌服务插件处理过配置文件才会生成 google_app_id（Firebase 自己也是靠它初始化的）。 */
    static boolean isAvailable(Context context) {
        return context.getResources().getIdentifier("google_app_id", "string", context.getPackageName()) != 0;
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        boolean available = isAvailable(getContext());
        JSObject result = new JSObject();
        result.put("available", available);
        result.put("platform", "android");
        if (!available) result.put("reason", UNAVAILABLE);
        call.resolve(result);
    }
}
