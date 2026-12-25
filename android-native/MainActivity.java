package com.yinxia.unlocker;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.JavascriptInterface;

import com.getcapacitor.BridgeActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.util.ArrayDeque;

/**
 * 音匣的 MainActivity。
 *
 * 除了 Capacitor 默认的 BridgeActivity 之外，给网页挂了一个原生小工具 window.NativeDb：
 *   在手机存储里自动找酷狗密钥库文件：
 *     · KGMusicV3.db（电脑酷狗）
 *     · mggkey_multi_process（安卓酷狗，用户自己用 root 文件管理器拷到 Download 的）
 *   系统文件选择器有时看不到这些文件，所以直接扫。读成 base64 交给网页解析。
 *
 * 读非媒体文件需要「所有文件访问权限」（MANAGE_EXTERNAL_STORAGE），
 * openSettings() 会打开系统里对应这个 App 的授权页。
 */
public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().addJavascriptInterface(new DbFinder(this), "NativeDb");
            }
        } catch (Throwable ignored) {
            // 实在挂不上也不影响其它功能（网页里会隐藏「手机里自动找」按钮）
        }
    }

    /** 网页通过 window.NativeDb.xxx() 调用 */
    public static class DbFinder {
        private final Activity activity;

        DbFinder(Activity activity) {
            this.activity = activity;
        }

        private boolean hasAllFiles() {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                return Environment.isExternalStorageManager();
            }
            return activity.checkSelfPermission(android.Manifest.permission.READ_EXTERNAL_STORAGE)
                    == PackageManager.PERMISSION_GRANTED;
        }

        @JavascriptInterface
        public String state() {
            JSONObject o = new JSONObject();
            try {
                o.put("available", true);
                o.put("granted", hasAllFiles());
            } catch (Exception ignored) {
            }
            return o.toString();
        }

        /** 打开「所有文件访问权限」设置页（旧系统就申请读存储权限） */
        @JavascriptInterface
        public void openSettings() {
            try {
                Intent i;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    i = new Intent(
                            Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                            Uri.parse("package:" + activity.getPackageName())
                    );
                } else {
                    activity.requestPermissions(
                            new String[]{android.Manifest.permission.READ_EXTERNAL_STORAGE}, 1001);
                    return;
                }
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.startActivity(i);
            } catch (Throwable ignored) {
            }
        }

        /** 在手机存储里找 KGMusicV3.db / mggkey_multi_process，返回 {"granted":bool,"paths":[...]} */
        @JavascriptInterface
        public String scan() {
            JSONObject out = new JSONObject();
            JSONArray paths = new JSONArray();
            try {
                out.put("granted", hasAllFiles());
                if (hasAllFiles()) {
                    File root = Environment.getExternalStorageDirectory();
                    long deadline = System.currentTimeMillis() + 8000; // 最多找 8 秒
                    ArrayDeque<Object[]> queue = new ArrayDeque<>();
                    queue.add(new Object[]{root, 0});
                    int visited = 0;
                    while (!queue.isEmpty() && visited < 3000) {
                        if (System.currentTimeMillis() > deadline) break;
                        Object[] cur = queue.poll();
                        File dir = (File) cur[0];
                        int depth = (Integer) cur[1];
                        File[] kids = dir.listFiles();
                        if (kids == null) continue;
                        visited++;
                        for (File f : kids) {
                            String n = f.getName();
                            if (f.isFile()) {
                                if (n.equalsIgnoreCase("KGMusicV3.db") || n.equalsIgnoreCase("mggkey_multi_process")) {
                                    JSONObject it = new JSONObject();
                                    it.put("path", f.getAbsolutePath());
                                    it.put("size", f.length());
                                    it.put("mtime", f.lastModified());
                                    paths.put(it);
                                }
                            } else if (depth < 4
                                    && !n.startsWith(".")
                                    && !n.equalsIgnoreCase("Android")
                                    && !n.equalsIgnoreCase("DCIM")
                                    && !n.equalsIgnoreCase("Movies")) {
                                queue.add(new Object[]{f, depth + 1});
                            }
                        }
                    }
                }
            } catch (Throwable ignored) {
            }
            try {
                out.put("paths", paths);
            } catch (Exception ignored) {
            }
            return out.toString();
        }

        /** 把指定密钥库文件读成 base64 返回（失败返回空串） */
        @JavascriptInterface
        public String readB64(String path) {
            try {
                if (path == null) return "";
                File f = new File(path);
                String root = Environment.getExternalStorageDirectory().getAbsolutePath();
                if (!f.isFile() || !f.getAbsolutePath().startsWith(root)
                        || !(f.getName().equalsIgnoreCase("KGMusicV3.db")
                            || f.getName().equalsIgnoreCase("mggkey_multi_process"))) {
                    return "";
                }
                FileInputStream in = new FileInputStream(f);
                try {
                    ByteArrayOutputStream bos = new ByteArrayOutputStream();
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
                    return Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
                } finally {
                    in.close();
                }
            } catch (Throwable ignored) {
                return "";
            }
        }
    }
}