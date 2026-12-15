package com.doubleh.logistics;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.os.Build;
import android.os.Bundle;
import android.content.Intent;
import android.net.Uri;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class MainActivity extends BridgeActivity {
    private WebView legacyView;

    @Override
    protected void load() {
        // Android 7 上已安装的 Chrome 不一定是当前 WebView；先看实际引擎 UA。
        WebView probe = new WebView(this);
        Matcher version = Pattern.compile("Chrome/(\\d+)").matcher(probe.getSettings().getUserAgentString());
        boolean outdated = version.find() && Integer.parseInt(version.group(1)) < 111;
        if (!outdated) {
            probe.destroy();
            // 没有谷歌配置时换上不会抛异常的推送部件；要排在 Capacitor 自动登记的同名部件之后才能盖住它。
            if (!DhPushPlugin.isAvailable(this)) registerPlugin(DhSafePushNotificationsPlugin.class);
            super.load();
            return;
        }
        // 不创建 Bridge、不访问网站：旧引擎直接运行没有注入现代 JS 的本地 ES5 页面。
        probe.getSettings().setJavaScriptEnabled(true);
        probe.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                Uri target = Uri.parse(url);
                if ("https".equals(target.getScheme()) && "play.google.com".equals(target.getHost())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, target)); }
                    catch (android.content.ActivityNotFoundException ignored) { }
                }
                return true;
            }
        });
        legacyView = probe;
        setContentView(probe);
        try (InputStream input = getAssets().open("public/offline.html")) {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            probe.loadDataWithBaseURL("https://localhost/", output.toString("UTF-8"), "text/html", "UTF-8", null);
        } catch (java.io.IOException e) {
            throw new IllegalStateException("Missing bundled offline page", e);
        }
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() { moveTaskToBack(true); }
        });
    }

    // 默认通知分组：后台发来的推送没有指定分组时都进这一个。重要程度“高”才会弹横幅。
    // 分组建好后客户可以在系统设置里改，重复创建不会覆盖客户的设置。
    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationChannel channel = new NotificationChannel(
            getString(R.string.default_notification_channel_id),
            getString(R.string.default_notification_channel_name),
            NotificationManager.IMPORTANCE_HIGH);
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }

    @Override
    public void onDestroy() {
        if (legacyView != null) {
            legacyView.destroy();
            legacyView = null;
        }
        super.onDestroy();
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 自己写的原生功能要在 super.onCreate 之前登记（Capacitor 的规矩）
        registerPlugin(XtPrintPlugin.class);
        registerPlugin(DhPushPlugin.class);
        createNotificationChannel();
        super.onCreate(savedInstanceState);
        // 旧 WebView 的本地页不创建 Capacitor Bridge，也必须使用白色系统图标。
        getWindow().setStatusBarColor(getColor(R.color.dh_page_bg));
        getWindow().setNavigationBarColor(getColor(R.color.dh_page_bg));
        getWindow().getDecorView().setBackgroundColor(getColor(R.color.dh_page_bg));
        WindowInsetsControllerCompat systemBars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        systemBars.setAppearanceLightStatusBars(false);
        systemBars.setAppearanceLightNavigationBars(false);
        // 上传图片时「拍照 / 相册」都能选（见 XtWebChromeClient）；其余行为照 Capacitor 原来的
        if (bridge != null) bridge.getWebView().setWebChromeClient(new XtWebChromeClient(bridge));
        // 键盘弹出 / 收起时网页窗口底部留白跟着键盘动画逐帧走（第 80b 轮，见 KeyboardFollow）；旧本地页不需要
        if (bridge != null) KeyboardFollow.install(getWindow().getDecorView(), bridge.getWebView());
    }
}
