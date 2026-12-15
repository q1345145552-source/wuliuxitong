package com.doubleh.logistics;

import android.os.Build;
import android.view.View;
import androidx.annotation.NonNull;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsAnimationCompat;
import androidx.core.view.WindowInsetsCompat;
import java.util.List;

/**
 * 键盘弹出 / 收起时，网页窗口的底部留白跟着键盘动画逐帧变化（第 80b 轮）。
 *
 * Capacitor 8 的 SystemBars（SystemBars.java initWindowInsetsListener）在收到键盘高度时，一次性把
 * decorView 的底部 padding 设成键盘高度（收起时设回手势条高度，或新 WebView 下设成 0）。键盘本身是动画，
 * 网页窗口却一步变矮 / 变高：打开时先露出深蓝底、输入栏先跳；收起时键盘先走、空白一会儿输入栏才落下。
 *
 * 这里不替换 SystemBars 的 insets 监听（它还负责状态栏、手势条的安全区和 --safe-area-inset-* 注入），
 * 只在键盘动画期间接管 decorView 的底部 padding：
 *   - onPrepare：记下动画开始前的底部 padding；
 *   - 随后系统按“动画结束时”的状态派发 insets：SystemBars 先把 padding 设成终点值，接着派发到 WebView，
 *     我们在 WebView 这一站记下终点、把 padding 放回起点（keepAnimatedBottom），排版看不到终点值；
 *     动画期间系统还会再派发几次，同样放回此刻的动画值；
 *   - onProgress：底部 padding = max(不带键盘时的留白, 此刻键盘的高度)，每帧跟着键盘走；
 *   - onEnd：放回 SystemBars 算好的终点值，之后完全照 SystemBars 原样。
 * 所以留白始终只有一份（不会和 SystemBars 叠加），左右上三边不动。
 *
 * 只在 Android 11（API 30）及以上登记：那里系统真的逐帧派发键盘动画。更老的系统不登记，
 * 行为和改前一样（一次性变化）。
 */
final class KeyboardFollow extends WindowInsetsAnimationCompat.Callback {
    private final View root;
    private int startBottom = -1;
    private int endBottom = -1;
    private int currentBottom = -1;
    private boolean running;
    private boolean preparing;

    private KeyboardFollow(View root) {
        super(DISPATCH_MODE_STOP);
        this.root = root;
    }

    static void install(View root, View webView) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return;
        KeyboardFollow follow = new KeyboardFollow(root);
        ViewCompat.setWindowInsetsAnimationCallback(root, follow);
        // 键盘的位置已经由 decorView 的底部留白体现（网页窗口本身变矮）。WebView 若再拿到键盘 insets，
        // Chromium 会按“键盘盖住了网页多少”再缩一次网页：动画开始时窗口还没变矮，网页先缩到终点、再随留白
        // 来回抖。所以只给 WebView 去掉键盘那一份，状态栏 / 手势条 / 刘海等其余 insets 原样往下传。
        ViewCompat.setOnApplyWindowInsetsListener(webView, (v, insets) -> {
            follow.keepAnimatedBottom();
            return ViewCompat.onApplyWindowInsets(v, new WindowInsetsCompat.Builder(insets)
                .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
                .setVisible(WindowInsetsCompat.Type.ime(), false)
                .build());
        });
    }

    private static boolean isIme(WindowInsetsAnimationCompat animation) {
        return (animation.getTypeMask() & WindowInsetsCompat.Type.ime()) != 0;
    }

    @Override
    public void onPrepare(@NonNull WindowInsetsAnimationCompat animation) {
        if (!isIme(animation)) return;
        // 连续开关时上一段还没结束：从此刻画面上的值接着走
        startBottom = root.getPaddingBottom();
        endBottom = -1;
        preparing = true;
    }

    @NonNull
    @Override
    public WindowInsetsAnimationCompat.BoundsCompat onStart(@NonNull WindowInsetsAnimationCompat animation, @NonNull WindowInsetsAnimationCompat.BoundsCompat bounds) {
        if (!isIme(animation) || startBottom < 0) return bounds;
        preparing = false;
        if (endBottom < 0) endBottom = root.getPaddingBottom();
        running = endBottom != startBottom;
        if (running) setBottom(currentBottom = startBottom);
        return bounds;
    }

    @NonNull
    @Override
    public WindowInsetsCompat onProgress(@NonNull WindowInsetsCompat insets, @NonNull List<WindowInsetsAnimationCompat> animations) {
        if (!running) return insets;
        boolean ime = false;
        for (WindowInsetsAnimationCompat animation : animations) ime |= isIme(animation);
        if (!ime) return insets;
        Insets keyboard = insets.getInsets(WindowInsetsCompat.Type.ime());
        // 不带键盘时的留白（手势条高度，或 0）是起点和终点里小的那个；键盘高过它时跟着键盘
        int rest = Math.min(startBottom, endBottom);
        int high = Math.max(startBottom, endBottom);
        setBottom(currentBottom = Math.min(high, Math.max(rest, keyboard.bottom)));
        return insets;
    }

    @Override
    public void onEnd(@NonNull WindowInsetsAnimationCompat animation) {
        if (!isIme(animation)) return;
        // 最后放回 SystemBars 按结束状态算好的值，之后完全照它原样
        if (running) setBottom(endBottom);
        running = false;
        preparing = false;
        startBottom = -1;
        endBottom = -1;
        currentBottom = -1;
    }

    /**
     * 动画期间系统还会再派发几次（结束状态的）insets，SystemBars 的监听每次都把留白一下设回终点值。
     * decorView 的监听先跑、再派发给 WebView，所以在 WebView 这一站把留白放回此刻的动画值，排版只看到这一个值。
     */
    void keepAnimatedBottom() {
        if (preparing) {
            // 动画开始前这一次：SystemBars 刚按结束状态设好留白，记下终点，画面先留在起点
            endBottom = root.getPaddingBottom();
            setBottom(currentBottom = startBottom);
        } else if (running && currentBottom >= 0) {
            setBottom(currentBottom);
        }
    }

    private void setBottom(int bottom) {
        if (root.getPaddingBottom() == bottom) return;
        root.setPadding(root.getPaddingLeft(), root.getPaddingTop(), root.getPaddingRight(), bottom);
    }
}
