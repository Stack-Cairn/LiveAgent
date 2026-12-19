# 移动客户端架构（Android / iOS）

## 定位

| 平台 | 形态 |
|---|---|
| Android | 单机应用。APK 内置 K-brain 和 Gateway，安装后配置模型即可使用，不需要桌面端或外部网关。 |
| iOS | 远程客户端。iOS 不允许应用启动子进程，目前只能连接用户自己部署的 Gateway。 |

## Android

```text
MainActivity（WebView）
   │ http://127.0.0.1:<端口>
   ▼
libgateway.so ──-kbrain-url 直连──> libkbrain.so ──HTTPS──> 模型供应商
   ▲                                    ▲
   └────────── BackendService ──────────┘  启动、守护、停止
```

界面就是 Gateway 内嵌的 WebUI，与浏览器端是同一份代码；K-brain 直连模式的能力边界也相同，见 [gateway.md](gateway.md)。

| 文件 | 职责 |
|---|---|
| `LocalBackend.kt` | 启动两个程序并检查就绪，异常退出时重启，连续失败 4 次后报告原因。纯 JVM 代码，单元测试用真实子进程驱动。 |
| `BackendService.kt` | 前台服务，让任务在 App 退到后台后继续；通知上的「停止」会结束两个程序并关闭 App。 |
| `MainActivity.kt` | 承载 WebView，注入登录令牌和 `bridge.js`。 |
| `FileTransfers.kt` | 上传和下载，使用系统文件界面。 |

几处由系统限制决定的做法：

- **程序以 `lib*.so` 命名**：Android 10 起应用只能执行安装器解压到 `nativeLibraryDir` 的文件，因此开启 `useLegacyPackaging`。
- **必须用 NDK 和 cgo 编译**：Go 自带的 DNS 解析依赖 `/etc/resolv.conf`，Android 上没有。
- **手机布局**：输入框只留“+”、语音和发送，附件、计划模式、权限、模型等在点“+”后展开的面板里；主题和设置在右上角头像菜单里。共享组件通过适配层的 `isPhoneApp()` 识别 App。
- **端口固定**：WebUI 的部分设置保存在浏览器存储里，按来源隔离。首次启动选定端口后一直沿用，被其他应用占用时才更换，此时这部分设置会重置。
- **K-brain 端口不固定**：每次启动由系统分配。Gateway 默认按完整地址校验上次的队列状态，端口变化会被当成另一个 K-brain，因此 App 设置 `LIVEAGENT_GATEWAY_KBRAIN_EPHEMERAL_PORT=true`，校验时忽略本机地址的端口。
- **K-brain 的 Android 适配**在 K-brain 仓库：SELinux 禁止应用创建硬链接，改为独占重命名（`internal/exclusive`）；Go 在 Android 上的 `time.Local` 恒为 UTC，改为读取 App 传入的 `TZ`。

### 数据与安全边界

| 主题 | 行为 |
|---|---|
| 监听范围 | 两个程序只监听 `127.0.0.1`。同一设备上的其他应用能连到端口，但没有令牌无法使用。 |
| 令牌 | 每次启动随机生成，只在内存和 WebView 存储中。启动时用一次性 nonce 确认端口后面是自己的 Gateway，再交出令牌。 |
| 数据 | 配置、会话和记忆在应用私有目录 `files/liveagent`，默认工作区为 `files/workspace`。已关闭备份与设备迁移，卸载即删除。 |
| 命令执行 | 使用系统自带的 `/system/bin/sh` 和 toybox，权限等于应用自身，无法访问其他应用的数据。Android 上没有额外的命令沙箱，K-brain 会如实报告不支持。 |
| 顶层导航 | 只有本机 Gateway 页面留在 App 内。其他网站、新窗口和 `/t/` 隧道页交给系统浏览器；除 `http`、`https`、`mailto`、`tel` 外的协议被拦截。 |

### 当前限制

- 只支持 64 位 ARM 设备（`arm64-v8a`）。x86_64 上 Gateway 使用的纯 Go SQLite 会调用 `lstat`、`unlink` 等旧接口，被 Android 的 seccomp 规则终止。
- 系统不带 Git、Node.js、Python 等工具，依赖它们的命令、MCP 服务器和 Skills 无法运行。
- 依赖桌面端的功能不可用，例如 Computer Use、终端面板和 WebUI Git。
- 部分厂商系统会限制后台应用；长任务中断时，请在系统设置中允许 LiveAgent 后台运行。
- 不支持上传整个文件夹。

## iOS

Swift / UIKit 工程，iOS 16+，用 Xcode 16 或更高版本打开 `crates/agent-mobile/ios/LiveAgent.xcodeproj`。`LiveAgent/Core` 只依赖 Foundation，可用 `swift test` 单独测试，用例在 `crates/agent-mobile/test/gateway-address-cases.json`。

- 地址页保存 Gateway 的来源（协议、主机、端口）。未写协议时，局域网主机用 HTTP，其余用 HTTPS；公网 HTTP 会先提示风险。
- User-Agent 带 `LiveAgentMobile/<版本>`，WebUI 据此在登录页和用户菜单显示「更换网关」，点击后跳转 `liveagent://change-gateway`，由 App 拦截。
- 访问令牌由 WebUI 保存在 WebView 的本地存储中。证书错误不能跳过。

## 共用部分

| 路径 | 内容 |
|---|---|
| `crates/agent-mobile/shared/bridge.js` | 注入顶层页面的脚本，向 App 发送 JSON 消息 `theme`（状态栏颜色）、`download`（文件名、MIME、base64 内容）和 `download-failed`。单个文件上限 64 MiB。 |
| `crates/agent-gateway/web/src/lib/mobileShell.ts` | WebUI 按 User-Agent 识别 App。Android 为 `LiveAgentStandalone/<版本>`，由 App 自动登录，因此不显示「退出登录」。 |

## 构建与测试

Android 需要 JDK 21、Go、Android SDK（`platforms;android-37.0`）和 NDK，并设置 `ANDROID_HOME`：

```bash
make mobile-android-check    # 单元测试 + lint，不需要 NDK
make mobile-android-debug    # app/build/outputs/apk/debug/app-debug.apk
make mobile-android-release  # 配置签名后输出 app-release.apk，否则为未签名包
```

后两个命令会先执行 `mobile-android-backend`，由 `scripts/release/build-android-backend.mjs` 编译 K-brain 与 Gateway 并放入 `app/src/main/jniLibs`（不提交）。K-brain 默认取 `kbrain.lock.json` 锁定的版本；其中的 `androidSourceRevision`（可选）只对 Android 生效，用于桌面端锁定的版本尚未包含 Android 适配时。源码缺少适配会直接报错。

| Make 变量 | 说明 |
|---|---|
| `KBRAIN_SOURCE` | 改用本地 K-brain 源码目录，例如 `KBRAIN_SOURCE=../K-brain`。 |
| `MOBILE_ANDROID_ABIS` | 缺省 `arm64-v8a`。`x86_64` 只用于调试：需要可 root 的模拟器，执行 `adb shell setenforce 0` 后重启 zygote 以关闭 seccomp。 |

发布构建读取以下环境变量：

| 变量 | 说明 |
|---|---|
| `LIVEAGENT_APP_VERSION` | 版本名，缺省取 `crates/agent-gui/package.json`。 |
| `LIVEAGENT_ANDROID_VERSION_CODE` | 整数版本号，每次发布必须递增，缺省为 `1`；CI 使用构建时间（1970 年以来的分钟数）。 |
| `LIVEAGENT_ANDROID_KEYSTORE` | 签名文件的绝对路径。 |
| `LIVEAGENT_ANDROID_KEYSTORE_PASSWORD`、`LIVEAGENT_ANDROID_KEY_ALIAS`、`LIVEAGENT_ANDROID_KEY_PASSWORD` | 签名口令与别名。 |

iOS 需要 macOS 和 Xcode 16 或更高版本。真机运行和上架前，在 Xcode 的 Signing & Capabilities 中选择开发团队：

```bash
make mobile-ios-check        # swift test
make mobile-ios-simulator    # 模拟器构建，不签名
```

`.github/workflows/mobile.yml` 在移动端相关文件变更时运行：

- 构建 Android 调试包，`liveagent-android-arm64-debug` 可从运行结果页下载，每次签名不同，只用于临时试用；
- 在 main 上或手动触发时，另外构建用固定证书签名的 `liveagent-android-arm64`，可以覆盖安装之前的同签名版本（Secrets 见 [deployment.md](../operations/deployment.md)）；
- 在 Android 16 模拟器上运行 `crates/agent-mobile/test/android-smoke.mjs`：安装后自动登录，聊天，执行命令，访问外网，在 K-brain 被终止后恢复，并在关闭再打开后继续工作，截图和日志附在运行结果中；
- 测试 iOS 核心逻辑并构建模拟器版本。

推送 `v*` tag 时，`desktop-release.yml` 用同一证书构建 `LiveAgent-<tag>-Android-arm64.apk` 并随桌面端发布到 GitHub Releases。两个工作流都通过 `scripts/release/build-android-release.sh` 构建并核对证书。iOS 签名和两端的商店发布尚未接入。
