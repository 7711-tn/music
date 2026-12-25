---
AIGC:
  Label: "1"
  ContentProducer: 001191340100MA8QP9WJ5400000
  ProduceID: 09f4d652-f509-4c88-930b-561a842260b3:2aac806b-1db5-4cca-b003-8fa16e93a3e1
  ReservedCode1: ""
  ContentPropagator: 001191340100MA8QP9WJ5400000
  PropagateID: 09f4d652-f509-4c88-930b-561a842260b3:2aac806b-1db5-4cca-b003-8fa16e93a3e1
  ReservedCode2: ""
---
# 音匣 · 本地音乐解锁（网页端 + Android APK）

把从网易云 / QQ 音乐 / 酷狗 / 酷我下载的加密歌曲，在**你自己的手机或电脑上**解锁成普通音频（MP3 / FLAC / OGG / WAV…），
还可以一键转成 **MP3 / WAV**，方便放进录音机、复读机、车机、MP3 播放器。

- 🔒 **全程本地**：解密和转码都在浏览器 / 手机里完成，文件不会上传到任何服务器
- 📦 **一份代码两处用**：网页端（可 PWA 安装到桌面）→ Capacitor 包壳 → GitHub Actions 云构建 **APK**（不用装 Android Studio）
- 🎵 **支持格式**：
  - 网易云音乐 `.ncm`（带歌名 / 歌手 / 专辑 / 封面）
  - **QQ 音乐**：`.qmc0` / `.qmc3` / `.qmc2` / `.qmc4` / `.qmc6` / `.qmc8` / `.qmcflac` / `.qmcogg` / `.tkm`，
    新版 `.mflac` / `.mflac0` / `.mflac1` / `.mflac*`、`.mgg` / `.mgg*`，Moo `.bkc*`、微云后缀（`.666c6163` 等）
    — 三种流密码（静态表 / map / RC4）与尾附密钥（含 `QQMusic EncV2`）全部支持，解完自动读 ID3 / FLAC / OGG 标签
  - 酷狗音乐 `.kgm` / `.kgma` / `.vpr`（含安卓端 `.kgm.flac` 复合后缀）
  - 酷我音乐 `.kwm`
  - 酷狗新版 `.kgg` / KGM v5：**导入电脑上的 `KGMusicV3.db` 就能解**（页面上的「酷狗密钥库」卡片 → 导入 KGMusicV3.db；导入一次后会记住）
  - ⚠️ QQ 音乐 `STag` 后缀（不含密钥）与新版 `musicex`（密钥在 QQ 音乐客户端的 mmkv 数据库里）离线解不了，会给明确提示

> ⚖️ **免责声明**：本项目仅用于处理你**本人合法获取**（自己账号下载 / 购买）的音频文件，仅供个人备份与格式互转。
> 请遵守各音乐平台的服务条款与当地版权法律，**请勿传播解密后的文件或用于商业用途**。
> 解密算法来自公开的开源研究（见文末「致谢与许可」）。

---

## 一、手机上直接体验（不用装任何东西）

方式 1：电脑上把网页端跑起来，手机连同一个 WiFi 访问 `http://电脑IP:4173`

```bash
npm install
npm run build
npm run preview -- --host        # 终端会打印本机和局域网地址
```

方式 2（推荐）：部署到 GitHub Pages / 任意静态托管，手机浏览器打开 → 菜单「添加到主屏幕」，
就是一个接近原生 App 的 PWA，离线也能用。

---

## 二、打包成 APK（GitHub Actions 云构建，不需要本地装 Android SDK）

1. 在 GitHub 新建一个仓库，把本项目推上去（`main` 或 `master` 分支）

   ```bash
   git init
   git add .
   git commit -m "feat: 音匣 本地音乐解锁"
   git branch -M main
   git remote add origin https://github.com/<你的用户名>/<仓库名>.git
   git push -u origin main
   ```

2. 打开仓库的 **Actions** 页面 → 左边选 **Build Android APK** → 点 **Run workflow**（推送时也会自动触发）
3. 等 5～10 分钟，构建完成后在本次运行页面的 **Artifacts** 里下载 `yinxia-unlocker-debug-apk.zip`，
   解压得到 `app-debug.apk`，传到手机安装即可（首次安装需要在系统里允许「安装未知来源应用」）

> CI 里直接用 GitHub Ubuntu runner 预装的 Android SDK（`/usr/local/lib/android/sdk`），再用 `sdkmanager` 补装
> `platforms;android-36` / `build-tools;36.0.0`。**不要**加 `android-actions/setup-android@v3`：新版 cmdline-tools 已废弃
> `tools` 包，该 action 会死在 `Failed to find package 'tools'`。（实测踩过这个坑）
>
> **固定签名密钥（v1.1.1 起）**：仓库里带了 `keystore/yinxia.p12`，CI 里 `tools/patch_android.py` 会在生成的
> `android/app/build.gradle` 里加 `signingConfigs.stable`（PKCS12，别名 `yinxia`，口令 `yinxia123`）并让 debug / release 都用它。
> 因此**每次构建出来的 APK 签名一致**，可以覆盖安装升级，不用再卸载重装。
> 之前装过 v1.1.0 或更早版本的，因为用的是临时 debug 签名，**这一次需要先卸载一次**；从 v1.1.1 起就不用了。
> 构建日志里会打印 `apksigner verify --print-certs`，可核对证书 SHA-256 指纹（当前固定为 `0dc40a40…30673a`）。

想在本机打包（需要 Android Studio 2025.2+ / JDK 21 / Android SDK 36）：

```bash
npm install
npm run build
npx cap add android
npx cap sync android
npx cap open android          # 在 Android Studio 里点 Build → Build APK(s)
```

**手机上保存位置**：APK 版点「保存 / 全部保存」后，文件写入 `文档/音匣/`（即 `Documents/音匣/`），
在系统「文件管理 → 文档」里能看到，录音机 / 播放器可以直接选。

---

## 更新记录

### v1.3.1（2026-12-25）
- 支持 `.kge`（酷狗概念版 / 试听缓存的 KGM v3 文件，**免密钥**）：选文件的 accept 列表和类型识别都加了它
- README 补「手机上最省事的几条路」：概念版/降级版下载得到 .kgm；电脑酷狗播放一次手机传来的 .kgg 写 ekey

### v1.3.0（2026-12-25）（2026-12-25）
- 📱 **支持安卓酷狗的密钥文件 `mggkey_multi_process`**（MMKV 格式）
- 手机酷狗下载的 `.kgg`（KGM v5）密钥在 App 私有目录 `/data/data/com.kugou.android/files/mmkv/mggkey_multi_process`（概念版 `com.kugou.android.lite`）
- 需要 root（或带 root 的安卓模拟器 / `adb shell su`）把它拷到 `Download` 等公共目录，再用音匣「导入密钥库文件」或「手机里自动找」导入
- 「手机里自动找」现在也认 `mggkey_multi_process`；按钮文案改为「导入密钥库文件」
- 测试：KGG 37/37（新增 MMKV 样本解析 + 解密逐字节一致）；浏览器 E2E 上传 mggkey → 已导入 → 解 .kgg

### v1.2.4（2026-12-25）
- 🧪 候选 ekey 更全：不只扫「像 ekey 的字符串」，**已读到的 97 条 key 值全部计入候选**（含 hex / 原始 blob 的解码形式）
- 🔧 文件头里的 audioHash 可能带尾随 `NUL` 或大小写不一致 → 先归一到 32 位 hex 再查
- 失败提示会写明「已用库里 N 条候选 ekey 逐个试过，都不匹配」
- 测试：KGG 33/33（新增 hash 带尾随 NUL 用例）

### v1.2.3（2026-12-25）
- 🧭 **按候选 ekey 试解**：库里 hash 对不上时（换账号 / 表名变了 / hash 写法不同），把库里所有「疑似 ekey」逐个拿来试解音频开头（看是不是 fLaC / ID3 / OggS / RIFF / MP3 帧同步），对上就自动记住
- 🔤 **表名按账号分表**（`ShareFileItems_1134550567` 这类）也能整库扫描认出来；**ekey 存成 hex 文本**也能处理
- 诊断信息补「疑似 ekey 字符串 N 条」
- 测试：KGG 32/32（新增分表名、hex ekey、hash 对不上试解 3 个用例）

### v1.2.2（2026-12-25）
- 🧠 **整库扫描兜底**：ShareFileItems、DownloadItem 两张表都读不到密钥时，自动扫描库里所有表的所有列，找「同一行有 32 位 hex hash + ekey」的组合（不同酷狗版本可能把密钥换表/换列名存）
- 📋 失败提示带诊断：列出库里每张表及行数（例如 `ShareFileItems(0行)、DownloadItem(12行)`），并提示 **先把酷狗完全退出再复制 KGMusicV3.db**（否则最新写入可能还在 `KGMusicV3.db-wal` 里没合并进主库）
- 测试新增：未知表兜底 + 空库诊断（KGG 测试 24 项）

### v1.2.1（2026-12-25）
- 🐞 **修复「导入 KGMusicV3.db 后说没有密钥」**：酷狗会定期把 `ShareFileItems.EncryptionKey` 清空、把密钥回写到
  `DownloadItem.EnKey`（列 `EnHash` / `EnKey`），之前只查了第一张表 → 读到 0 条。
  现在 **两张表都读**（`DownloadItem` 兜底，`ShareFileItems` 优先覆盖），全 0 的 hash 行跳过。
- 版本号 `versionCode 4 / versionName 1.2.1`

### v1.2.0（2026-12-25）
- 🔍 **「手机里自动找」KGMusicV3.db**：安卓版密钥库卡片新增一个按钮 —— 不用系统文件选择器（有些机型的选择器里看不到 `.db` 文件），
  App 自己扫手机存储找 `KGMusicV3.db` 并读取。首次会引导去开「所有文件访问权限」（清单里加了 `MANAGE_EXTERNAL_STORAGE`）。
  实现：`android-native/MainActivity.java` 通过 `addJavascriptInterface` 暴露 `window.NativeDb`（state / openSettings / scan / readB64）。
- 系统文件选择器那路照旧可用（v1.1.1 起已去掉 accept 扩展名过滤）。
- 版本号 `versionCode 3 / versionName 1.2.0`

### v1.1.1（2026-12-25）
- 🔑 **固定签名密钥**：仓库自带 `keystore/yinxia.p12`（CI 的 `tools/patch_android.py` 给生成的 `android/app/build.gradle` 加 `signingConfigs.stable`），
  以后每次构建的 APK 签名都一致 → 直接覆盖安装升级，不用再卸载。装过旧版（≤ v1.1.0）的需先卸载一次。
- 版本号 `versionCode 2 / versionName 1.1.1`

### v1.1.0（2026-12-25）
- 支持导入酷狗 `KGMusicV3.db` 解 `.kgg`（KGM v5）
- 页面新增「酷狗密钥库」卡片（导入 / 清除 / 状态 / 失败项重试），密钥库存本地 IndexedDB

## 三、网页端本地开发

```bash
npm install
npm run dev        # 开发预览 http://localhost:5173
npm test           # 解密核心自测（Python 合成样本 → JS 解密 → 逐字节比对）
npm run build      # 产物在 dist/（纯静态，可丢到任何静态服务器）
npm run preview    # 本地预览 dist
```

### 使用流程

1. 点击 / 拖拽 `.ncm`、`.qmc0` / `.qmcflac` / `.mflac` / `.mgg`…、`.kgm`、`.kgma`、`.vpr`、`.kwm` 文件（支持多选、批量）
2. 自动解密：列表显示歌名 / 歌手 / 专辑 / 封面、原格式，点 ▶ 可以试听
3. 在「保存为」里选择目标格式：原格式 / MP3 320k / 192k / 128k / WAV
4. 单首点「保存」；或点「全部保存」——网页端会打包成 ZIP 下载，APK 端逐首写进 `文档/音匣/`

> 转码在浏览器里用 WebAudio + lamejs 完成（Chrome / 安卓 WebView 支持 MP3、FLAC、OGG、WAV、M4A）。
> 原文件本身就是 MP3 时不会重复压缩。WAV 是 16-bit PCM，兼容性最好但文件最大。

### 常见问题

| 问题 | 说明 |
|---|---|
| `.kgg` 能不能解？ | 能。**安卓版最简单：点「手机里自动找」**（v1.2.0 起）——首次会让你开「所有文件访问权限」，授权后它自己扫手机存储找 `KGMusicV3.db` 并导入。也可以手动选文件，详细步骤：<br>1. 先在**电脑**的酷狗客户端里把这首歌下载好（`.kgg` 就是这么来的，密钥也才会写进库）；<br>2. 找到电脑上的 `KGMusicV3.db`：一般在 `%APPDATA%\KuGou8\KGMusicV3.db`（也可以在资源管理器地址栏输入 `%APPDATA%` 找 `KuGou8` 文件夹；或酷狗安装目录下搜索 `KGMusicV3.db`）；<br>3. 把这个文件拷到**手机**：用微信/QQ 发「文件」给自己、数据线，或传到网盘再下载——**放到手机的 `Download` 目录最省事**；<br>4. 手机打开音匣 → 点「酷狗密钥库」卡片上的「**导入 KGMusicV3.db**」→ 在系统文件选择器里找到手机 `Download` 里那个 `KGMusicV3.db` → 选中；<br>5. 显示「已导入 · N 条密钥」后，之前失败的 `.kgg` 会自动重解，新加的 `.kgg` 也直接能解。<br>若提示「密钥库里没有这首歌的密钥」：这份库和你下载这首歌时用的酷狗账号/电脑不一致，在电脑酷狗重新下载一次再导出最新的库。密钥库只在本机解析（不上传），存在浏览器/App 本地，下次打开仍在 |
| QQ 音乐 `.mflac` / `.mgg` / `.qmcflac` 能解吗？ | 能。需要文件尾部带着密钥（官方客户端下载的正常都带），解完会从 ID3 / Vorbis Comment 读出歌名、歌手、专辑 |
| QQ 音乐提示 `STag` / `musicex` | `STag` 文件里没带密钥；`musicex` 是更新的格式，密钥存在 QQ 音乐客户端的本地数据库（mmkv）里，手机/离线解不了，需电脑端 unlock-music CLI 指定 mmkv 处理 |
| 提示「无法解码 … 不支持转码」 | 解码器不支持该原始格式（如 APE），请改用「原格式」保存 |
| 手机下载的歌在哪？ | 网易云：`Download/netease/cloudmusic/Music/`；酷狗：`Download/kgmusic/download/kgmusic/`；若在 `Android/data/` 里，普通文件选择器读不到，先用文件管理器挪到公共目录 |
| 文件大、手机内存不够 | 一次少选几首；APK 端已在清单里开了 `largeHeap`（见下） |
| 酷狗安卓端下载的是 `.kgm.flac` | 不用改名，直接拖进来就能识别（按文件头魔数识别） |

---

## 四、目录结构

```
music-unlocker/
├─ index.html                 页面骨架
├─ src/
│  ├─ main.js                 界面交互：拖拽 / 队列 / 渲染 / 保存
│  ├─ style.css               样式（浅色 / 深色自适应）
│  ├─ decrypt/                解密核心（纯 JS，无后端）
│  │  ├─ detect.js            魔数识别 + 音频格式检测
│  │  ├─ ncm.js               网易云 NCM
│  │  ├─ qmc.js               QQ 音乐 QMC（静态/map/RC4 + TEA 密钥派生）
│  │  ├─ kgm.js               酷狗 KGM / KGMA / VPR (crypto v3)
│  │  ├─ kwm.js               酷我 KWM
│  │  ├─ tags.js              读音频标签：ID3v2 / FLAC / OGG Vorbis Comment
│  │  ├─ aes.js               AES-128-ECB（基于 aes-js）
│  │  └─ index.js             统一入口 decryptFile()
│  └─ audio/transcode.js      WebAudio 解码 + WAV / MP3 编码
├─ public/
│  ├─ manifest.webmanifest    PWA 清单
│  ├─ sw.js                   离线缓存 Service Worker
│  └─ icons/                  图标
├─ tests/
│  ├─ make_fixtures.py        合成加密样本（Python 独立实现加密端）
│  ├─ run.mjs                 Node 自测：NCM/KGM/VPR/KWM 逐字节比对
│  ├─ qmc.test.mjs            Node 自测：QQ 音乐 QMC（官方测试向量）
│  └─ qmc/                    unlock-music CLI 的官方 QMC 测试向量（MIT）
├─ capacitor.config.json      Capacitor 配置（appId: com.yinxia.unlocker）
├─ .github/workflows/android.yml   APK 云构建流水线
└─ vite.config.js
```

---

## 五、技术栈与致谢

| 用途 | 项目 | 许可 |
|---|---|---|
| 解密算法（NCM / QMC / KGM / KWM），及 `tests/qmc/` 下的 QMC 官方测试向量 | [Unlock Music CLI](https://git.unlock-music.dev/um/cli)、[taurusxin/ncmdump](https://github.com/taurusxin/ncmdump)、[Brayn-Studio/freenote](https://github.com/Brayn-Studio/freenote) | MIT |
| AES-128-ECB | [aes-js](https://github.com/ricmoo/aes-js) | MIT |
| MD5 | [js-md5](https://github.com/emn178/js-md5) | MIT |
| MP3 编码 | [@breezystack/lamejs](https://github.com/breezystack/lamejs)（LAME 的 JS 移植） | LGPL-3.0 |
| ZIP 打包 | [JSZip](https://github.com/Stuk/jszip) | MIT / GPL-3.0 |
| Web → Android APK | [Capacitor](https://github.com/ionic-team/capacitor) + @capacitor/filesystem | MIT |
| 构建 | [Vite](https://github.com/vitejs/vite) | MIT |

算法实现参考了上述开源项目的公开格式研究（`unlock-music` 的 NCM/KGM/KWM 算法、`ncmdump` 的 NCM 密钥盒、
`freenote` 的 Kotlin 实现）；本项目的 JSCode 为独立重写，遵循 MIT 许可。

---

## 六、路线图（可以继续加的东西）

- [ ] 把歌名 / 歌手 / 封面**写进**输出文件的标签（目前只是读取；NCM 的元数据用于文件命名）
- [x] 酷狗 `.kgg`：导入电脑端的 `KGMusicV3.db` 后在网页端 / APK 里解密
- [ ] `.kgg` 的「密钥不在库里」时，提示里给出具体 AudioHash 方便排查
- [ ] 扫描手机常用下载目录、记住上次输出格式
- [ ] 转码换成原生 FFmpeg（APK 端更快、支持 APE 等更多格式）
- [ ] 上传到自建 Navidrome / 局域网音乐库