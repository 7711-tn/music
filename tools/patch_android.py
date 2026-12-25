# -*- coding: utf-8 -*-
"""CI 用：给 `npx cap add android` 生成的安卓工程打补丁。

1) 固定签名密钥：把仓库里的 keystore/yinxia.p12 拷进 app 目录，
   在 android/app/build.gradle 里加 signingConfigs.stable，并让 debug / release 都用它。
   （否则 GitHub Actions 每次跑都新生成一把 debug.keystore → 每次 APK 签名不一样 → 升级要卸载重装）
2) 版本号：versionCode 4 / versionName 1.2.1
3) 原生小工具：用仓库里的 android-native/MainActivity.java 覆盖生成的 MainActivity，
   给网页挂上 window.NativeDb（在手机里自动找 KGMusicV3.db，避开系统文件选择器看不到 .db 的问题）
4) AndroidManifest 加 MANAGE_EXTERNAL_STORAGE（读非媒体文件需要「所有文件访问权限」）
"""
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parent.parent
GV = ROOT / "android" / "app" / "build.gradle"
KS = ROOT / "keystore" / "yinxia.p12"
MANIFEST = ROOT / "android" / "app" / "src" / "main" / "AndroidManifest.xml"
NATIVE_MAIN = ROOT / "android-native" / "MainActivity.java"

VERSION_CODE = "4"
VERSION_NAME = "1.2.1"


def main():
    shutil.copyfile(KS, GV.parent / "yinxia.p12")
    s = GV.read_text(encoding="utf-8")

    if "signingConfigs" not in s:
        block = (
            "    signingConfigs {\n"
            "        stable {\n"
            '            storeFile file("yinxia.p12")\n'
            '            storeType "PKCS12"\n'
            '            storePassword "yinxia123"\n'
            '            keyAlias "yinxia"\n'
            '            keyPassword "yinxia123"\n'
            "        }\n"
            "    }\n"
            "    buildTypes {\n"
        )
        s = s.replace("    buildTypes {\n", block, 1)

    if "signingConfig signingConfigs.stable" not in s.split("buildTypes", 1)[1]:
        s = s.replace(
            "    buildTypes {\n        release {",
            "    buildTypes {\n"
            "        debug {\n"
            "            signingConfig signingConfigs.stable\n"
            "        }\n"
            "        release {\n"
            "            signingConfig signingConfigs.stable",
            1,
        )

    s = s.replace("versionCode 1", "versionCode " + VERSION_CODE, 1)
    s = s.replace('versionName "1.0"', 'versionName "%s"' % VERSION_NAME, 1)

    GV.write_text(s, encoding="utf-8")
    print("patched android/app/build.gradle: signingConfigs stable (yinxia.p12), "
          "versionCode %s / versionName %s" % (VERSION_CODE, VERSION_NAME))

    # 原生小工具：覆盖 MainActivity
    if NATIVE_MAIN.exists():
        target = GV.parent / "src" / "main" / "java" / "com" / "yinxia" / "unlocker" / "MainActivity.java"
        shutil.copyfile(NATIVE_MAIN, target)
        print("copied android-native/MainActivity.java -> ", target.relative_to(ROOT))

    # MANAGE_EXTERNAL_STORAGE（读 KGMusicV3.db 这类非媒体文件需要「所有文件访问权限」）
    ms = MANIFEST.read_text(encoding="utf-8")
    if "MANAGE_EXTERNAL_STORAGE" not in ms:
        ms = ms.replace(
            "    <application",
            '    <uses-permission android:name="android.permission.MANAGE_EXTERNAL_STORAGE" />\n\n    <application',
            1,
        )
        MANIFEST.write_text(ms, encoding="utf-8")
        print("patched AndroidManifest.xml: + MANAGE_EXTERNAL_STORAGE")


if __name__ == "__main__":
    main()