# Rakazo 本机与 CI 复跑手册

在仓库根目录使用 Bash。命令中的示例域名、构建路径、镜像标签和设备编号要以本次测试为准。每次先记录 `git rev-parse HEAD`、`git status --short`、`node -v`、`pnpm -v`、`docker version`、`maestro --version` 及设备版本。发布前核对本地未提交的补丁和 CI 检出的提交。部署主机配置见[部署手册](DEPLOYMENT.md)。

## 准备

- 使用根 `package.json` 支持的 Node（当前为 `^24.24.0 || >=26.15.1`）和 pnpm 12.18.0。准备 Docker、Google Chrome、可用的图形会话和 Playwright Chromium。采用无个人配置的测试工作区，禁止设置外部数据库、线上服务凭据、实付或收费模型。只有 X02 使用回环地址上的本地推理。
- 设备使用专用模拟器。准备 Maestro、Java 17、Android SDK 与 Xcode。实测组合为 Maestro 2.14.0、AOSP API 36 arm64、iOS 27.2 和 Xcode 27.3。客户端包名为 `com.rakazo.app`。构建号、默认服务器以及签名方式均应记录。
- 测试栈先生成 Prisma，再迁移临时库。避免两个生成器并写，Web E2E 与联测也要串行，因为两者共用构建目录。运行前为测试分配空闲端口，保留上一轮的 Playwright 工件。
- macOS 默认 Docker 套接字不存在时，启动脚本通过 `isolated-runner.sh` 读取本机 Docker 上下文的 Unix 套接字并将它仅传给测试进程。若失败，检查 `docker context inspect --format '{{.Endpoints.docker.Host}}'` 指向的本地套接字是否存在，重启对应本机引擎。脚本拒绝远程地址，无需更改系统软链接。

```bash
pnpm install --frozen-lockfile
pnpm --filter @rakazo/db exec prisma generate
pnpm --filter @rakazo/web exec playwright install chromium
docker info >/dev/null
bash docs/testing/cross-platform/check-deployment.sh
```

## 单元与集成

```bash
bash docs/testing/cross-platform/run-units.sh frontend
bash docs/testing/cross-platform/run-units.sh backend
# macOS 缺少 dpkg 时，预先准备 Debian 镜像
docker image inspect node:24-bookworm-slim >/dev/null || docker pull node:24-bookworm-slim
bash docs/testing/cross-platform/run-units.sh shared
bash docs/testing/cross-platform/check-billing-control.sh
bash docs/testing/cross-platform/run-shared.sh --full
bash docs/testing/always-on/run-always-on.sh
bash docs/testing/always-on/check-deadline.sh
env -i PATH="$PATH" HOME="$HOME" NODE_ENV=test RAKAZO_ENV_FILE=none node --import tsx docs/testing/always-on/check-completion.mjs
env -i PATH="$PATH" HOME="$HOME" NODE_ENV=test RAKAZO_ENV_FILE=none node --conditions=rakazo-lab --import tsx docs/super-agent/always-on/lab/run.mjs --regression
bash docs/testing/cross-platform/check-backup.sh
```

时钟对照要求错误裁决准确命中截止时刻的断言，新库上的原实现须再次通过。Worker 对照要求默认配置至少一次在写事务提交前返回并看到两行，生产配置每次都只能在提交后读到一行。两个对照都保存 `result.json`。实验组的 `regression.json` 必须与本轮运行目录中的 `databaseRestart.json` 同时存在，进程还须正常结束。实验回归与数据库测试有交集，单独报告。

分组脚本使用 Vitest 的 `isolated` 和 `shared` 项目，每次生成独立的 `.tmp/units-组名.随机值/`，内含 `head.txt`、`report.json` 和 `vitest.log`。默认两个 worker。测试夹具依赖 POSIX 目录权限，运行子进程使用 umask 022，报告父目录保持 0700。共享组在缺少 dpkg 时用临时只读、无网络的 Debian 容器执行真实 dpkg，保留镜像 ID 与版本，退出后销毁容器。高负载时先停止本轮其他编译工作，再用 `QA_WORKERS=1` 从头测量，保留两次报告。不要改变计时门槛。单独的进程测试使用 Linux CI 环境执行 `pnpm exec vitest run --project processes`。移动、桌面应用专用目录及共享 UI 使用前端组。各包分组见 [run-units.sh](run-units.sh)。

共享回归脚本会运行计费、Webhook、截图配置测试。不加参数时仅选择产品旅程、权限、上传、设备会话、成员、结账与余额回归。加 `--full` 后运行全部非 Goals 的 PostgreSQL 文件和 Testkit 的 product 旅程，本次共 264 个文件。Always-on 另含 144 个 PostgreSQL 文件与 71 个单元文件。两组的 PostgreSQL 清单不重叠。旧客户端需要完整的 Git 历史。回档只在受保护的隔离库中执行。Testkit 与 E2E 启动时均会生成 Prisma 客户端，按顺序执行这些入口。

计费反向实验只在退出时自动清理的副本里把订阅激活当成首次付款。验证唯一失败属于首笔到账条件，随后对原始实现全文件复跑。保留 `.tmp/billing-qa.*/fault.json` 和 `restored.json`。不要与其他按文件模式扫描的 Vitest 任务并发。

## 原生 Release 构建

从本次代码生成专用原生构建，公开域名仅用于确认默认入口。已有原生目录时，先核对它来自相同的源代码和锁文件。下面的 prebuild 会写入原生目录，只在干净的测试副本使用。不要清空日常设备、个人钥匙串或用户配置。

```bash
export EXPO_NO_DOTENV=1 RAKAZO_ENV_FILE=none
export EXPO_PUBLIC_API_URL=https://app.rakazo.com
export INTEROP_IOS='<专用 iOS 模拟器 UDID>'
export INTEROP_ANDROID='<专用 Android 模拟器序列号，如 emulator-5554>'
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export PATH="$HOME/.maestro/bin:$ANDROID_HOME/platform-tools:$PATH"
export JAVA_HOME="$(/usr/libexec/java_home -v 17)"
pnpm --filter @rakazo/mobile exec expo prebuild --platform ios
pnpm --filter @rakazo/mobile exec expo prebuild --platform android

xcodebuild -workspace apps/mobile/ios/Rakazo.xcworkspace -scheme Rakazo \
  -configuration Release -sdk iphonesimulator \
  -destination "platform=iOS Simulator,id=$INTEROP_IOS" \
  -derivedDataPath "$PWD/.tmp/qa-ios" ONLY_ACTIVE_ARCH=YES \
  CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- COMPILER_INDEX_STORE_ENABLE=NO build
codesign --verify .tmp/qa-ios/Build/Products/Release-iphonesimulator/Rakazo.app

NODE_ENV=production apps/mobile/android/gradlew -p apps/mobile/android \
  :app:createBundleReleaseJsAndAssets --rerun :app:assembleRelease --max-workers=3 -PreactNativeArchitectures=arm64-v8a --no-daemon
```

按实际 Android 模拟器 ABI 调整架构。通过设备面板安装生成的 `Rakazo.app` 和 `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`。模拟器本地签名和商店签名是两条不同的验收路径。iOS 若启动后提示无法加载访问权限，检查原生签名、钥匙串和 Bundle ID。本轮使用 Xcode 在构建阶段本地签名成功，事后给无签名包补签没有成功。

### Cloud 公开入口

从专用测试应用的未登录状态开始。若有上轮已结束的本地会话，先通过正常退出流程回到登录页。用默认服务器验证域名和表单，禁止输入生产账号或提交注册。

```bash
out=$(mktemp -d "$PWD/.tmp/qa-cloud.XXXXXX")
for device in "$INTEROP_IOS" "$INTEROP_ANDROID"; do
  MAESTRO_CLI_NO_ANALYTICS=1 maestro --device "$device" test \
    --test-output-dir "$out/$device" --format junit --output "$out/$device.xml" \
    apps/mobile/.maestro/cloud-sign-in.yaml
done
```

在浏览器的临时配置中打开 Cloud 登录页。启动本次构建的 Electron，使用新的应用数据目录，选择 **Rakazo Cloud**。分别保存页面和真实窗口截图。手机流程检查默认地址，覆盖首次进入及回访两种起点，并同时验证注册页、登录页与输入框。

### 在不影响其他账号的情况下隔离 iOS 存储

优先用无历史账号的专用模拟器与标准 Release 包。若设备上有已保存账户，设置页只提供“退出所有账户”。不要点击，不要清空钥匙串。可用下列命令从已准备好的 Expo iOS 工程生成另一份隔离 Release。构建需要 Xcode、Python 3、Pods 和普通的项目依赖。

```bash
bash docs/testing/cross-platform/build-ios-isolated.sh
export INTEROP_IOS_VARIANT=isolated
```

通过设备面板安装脚本打印的应用。脚本临时复制 Xcode 工程及其标识配置，区分应用、应用组和 URL Scheme。原应用标识为 `com.rakazo.app`，隔离包为 `com.rakazo.app.interop`，链接使用 `rakazointerop:///`。业务源码和默认 Cloud 地址不变。记录两个 JS bundle 的 SHA-256、实际签名检查和安装目标。隔离构建仅用于模拟器验收，不替代标准包和商店签名检查。公开入口用上节的原始应用验证。标准包联测前取消此变量。

## 一条命令运行同账号跨端验收

```bash
bash docs/testing/cross-platform/run-interop.sh
```

同时设置两个设备变量才是完整四端验收。只设置一个时是单移动平台诊断。脚本拒绝没有设备、非法序列号或冲突端口的配置。默认 `API_PORT=3194`、`WEB_PORT=5194`，可改用其他空闲的非特权端口。手机只允许连接本机测试 API。Android 使用 `adb reverse --no-rebind` 并在退出时移除本次映射。iOS 的环回地址能直达 Mac。不要给此脚本指定真实 Cloud 主机。

脚本清空继承的业务环境，构建 Electron，按 Playwright 的 `E2E_INTEROP=1` 模式使用本机 Google Chrome、临时 Electron 用户目录和真实原生客户端。测试登录页先核对回环地址，随后才输入合成账号。服务端按照代码注册 WebSocket 升级、通知订阅与出站离线模型。应用以运行角色访问数据库，核查程序在独立测试容器中只读校验。不得使用其他账号的存储状态。

### 核查结果

脚本打印六位运行编号。以下命令验证通过、截图、各端回执与归档完整性。

默认要求 Web、Electron、iOS 和 Android 同轮参加。若只启动一种原生平台，在编号后追加 `ios` 或 `android` 校验该子集。只有结果中 `fourClients` 为 `true` 才能登记为四端通过。

```bash
run='<六位运行编号>'
node docs/testing/cross-platform/verify-interop.mjs "$run"
(cd ".tmp/interop-qa/artifacts/$run" && shasum -a 256 -c SHA256SUMS)
```

- `head.txt` 与 `node.txt` 标明基线和运行时，`journey.json` 按顺序记录已完成的业务步骤及累计毫秒数。总时长读 `playwright.json` 的 `stats.duration`，原生子流程用 XML 报告中的时间，不能重复相加。
- `before.json` 和 `after.json` 是同一持久化会话的重启前后快照，包含两个窗口各自呈现的完整消息 ID 顺序、从接口实际读取的用户文本、作者数和桌面连接数。`permissions.json` 保存撤权前后和个人会话的响应状态，`file.json` 保存附件行和下载字节的 SHA-256，`closure.json` 记录删除和逐端退出。
- `web-*.png`、`desktop-*.png`、`ios-*.png`、`android-*.png` 分别由对应客户端采集。核对本轮唯一标记与截图内容。检查脚本核对 PNG 文件头、尺寸、数量和报告一致性，截图内容另作人工复核。只允许存在本轮合成数据。
- `playwright/` 内含失败截图、Maestro 设备层级和明细。联测在输入凭据期间关闭 Trace 和视频。保留本机受限访问的原始日志，分享时去除登录信息、会话、设备标识和本机路径。不要提交 `.tmp/`、应用包或浏览器配置。

### 可恢复的重复提交故障

在两个专用模拟器上按上文配置后执行以下命令。第一条命令预期以非零状态结束。脚本在浏览器重连后通过输入框再次提交同一条 Web 文本，仍然只期望原定的四次发送。该实验验证检测能力，不能证明系统应该合并用户有意再次发送的相同内容。

```bash
bash docs/testing/cross-platform/run-interop.sh --inject-duplicate
run='<故障轮编号>'
dir=".tmp/interop-qa/artifacts/$run"
test -s "$dir/web-injected-duplicate.png"
grep -F 'Injected one extra submission through Web' "$dir/journey.json"
grep -F 'Exactly one persisted user message and one reply per planned send' "$dir/run.log"
```

打开错误明细确认实际结果多出一对 user 和 bot。若在登录、构建或其他步骤先失败，不能据此认定故障已被检测。恢复时用相同设备执行不带参数的 `bash docs/testing/cross-platform/run-interop.sh`。它会重建数据库、账号和桌面配置。保留原有失败目录，检查新编号的完整回执。证据首次核验时生成校验清单，后续核验要求现有清单与文件一致。

## 定向断网及前台删除 X01.R

这条链使用 T3 Code 的独立隐私浏览器、后台 Electron、专用 iPhone 和无窗口 APKsim。仅操作本机的 Testkit 账号。网页和桌面共用构建版 Web 应用，手机各走一个回环入口，四端共享同一套服务和 PostgreSQL。切断只作用于本次测试的代理连接。常规 Playwright 套件仍由 CI 运行。

1. 按上文安装标识为 `com.rakazo.app.interop` 的 iOS Release 和 arm64 Android QA 包。确认 3195、3196、3197、5195 均空闲。终端 A 在仓库根执行 `bash docs/testing/cross-platform/run-reconnect.sh`。保留打印的目录，等待 Ready。终端 A 接受整行命令，`status` 返回每端的活动订阅、拒绝、收发及导航次数，`history` 保存脚本模型完成后的 API 与 SQL 核对结果。提示模型尚未完成时等到回复结束再取证，不重复提交。
2. 终端 B 设置本轮变量和下列函数。终端 C 执行同样的变量定义供桌面使用。仅复用本轮终端 A 创建的临时目录。每次重跑从新目录开始。

```bash
umask 077
run="$PWD/.tmp/relay-qa.<本轮后缀>"
interop=apps/web/e2e/interop
code=$(node -p 'require(process.argv[1]).code' "$run/plan.json")
export INTEROP_IOS='<专用模拟器标识>'
apk="$PWD/apps/mobile/android/app/build/outputs/apk/release/app-release.apk"
mkdir -p "$run/web"
relay_ios() {
  MAESTRO_CLI_NO_ANALYTICS=1 node --import tsx "$interop/relay-phone.mjs" "$run" ios "$1"
}
relay_android() {
  ANDROID_CLI_APKSIM=1 python3 docs/testing/cross-platform/real-apksim.py "relay-$1" \
    --instance "rakazo-qa-relay-$code" --run "$run" --apk "$apk" --url http://127.0.0.1:3197
}
relay_desktop() {
  env -i PATH="$PATH" HOME="$HOME" LANG=en_US.UTF-8 CI=1 NODE_ENV=test RAKAZO_ENV_FILE=none \
    node --import tsx "$interop/relay-desktop.mjs" "$run" "$@"
}
relay_web() {
  node "$interop/relay-web.mjs" "$run" "$@"
}
```

3. 使用 T3 的 `preview_status` 确认隐私配置，新建独立标签页并显式打开 `http://127.0.0.1:5195/sign-in`。若服务端口预览自动选了 localhost，登录前改用上述 IPv4 地址。只从 `$run/private/account.json` 取本轮合成凭据，不打印、不贴入日志。通过预览定位器登录，点创建菜单中的 New bot，名称用 `plan.json` 的 bot 字段。等首次欢迎内容结束，执行 `history`，C 运行 `relay_desktop` 登录同一账号并输入 `read created`。Web 发送一次 `BrowserR`，其中下文的 R 均替换为本轮六位 code。等回复后执行 `history`。这两张 Web 截图分别保存为 `created.png` 和 `initial.png`。
4. 执行 `relay_ios exchange`、`relay_android login` 和 `relay_android send`，上一端收到回复并有历史记录后再发下一条。检查两端都读到 BrowserR，先后出现 IphoneR、AndroidR。执行 `history`，桌面输入 `read both-phones`。后台窗口可在已完成的阶段间 `quit`，随后 `relay_desktop --resume` 恢复同一资料目录。断网、撤权、删除的前后检查期间必须维持该窗口。
5. Web 取证统一使用 `relay_web 阶段名` 输出的只读表达式，在同一 T3 标签页通过 `preview_evaluate` 读取。将返回对象的 JSON 作为 `relay_web 阶段名 --save` 的标准输入。保存前确保 `history` 与该阶段一致。用 `preview_snapshot` 的保存功能，将对应 PNG 复制到 `$run/web/阶段名.png`。后文指定其他文件名的按指定名称保存。不得以接口写入或变更 DOM 替代界面操作。

按表中顺序在 A 切断一个接收端。先看 `status`，发送和接收两端均须有活动订阅。收到 Disconnected 后只发一次。服务端完成回复、断网端出现被拒请求且原界面仍无新消息后输入 `restore`。输入 `check` 前，确认接收端 `live` 已恢复、`opens` 增加，期间不能刷新或重启。两台手机的 reconnect 步骤先在前台检查原会话，随后才关闭并重新启动应用。每步都以真实结果为准，若发送是否成功尚不清楚，只能核对 `history` 和计数。

| A 中的命令        | 另一端的提交         | 恢复前检查                                       | 恢复后检查                                                                |
| ----------------- | -------------------- | ------------------------------------------------ | ------------------------------------------------------------------------- |
| `cut web desktop` | C 输入 `send`        | Web 取证 `web-offline`                           | A 输入 `history`，Web 取证 `web-online`，确认文档时间原点不变             |
| `cut desktop web` | 网页发 `GapdesktopR` | C 输入 `read desktop-offline`                    | 更新 `history` 后，C 输入 `read desktop-online`                           |
| `cut ios web`     | 网页发 `GapiosR`     | A 核对 `history`，B 执行 `relay_ios offline`     | 在线后执行 `relay_ios reconnect`，在首次检查和重启之间由 A 确认订阅已恢复 |
| `cut android web` | 网页发 `GapandroidR` | A 核对 `history`，B 执行 `relay_android offline` | 在线后执行 `relay_android read`，A 确认后执行 `relay_android reopen`      |

- 离线时 Web 与桌面需对照上一阶段的历史。在前两行中等恢复后才更新 `history`，避免错误地把新消息列为断网时可见。手机的 UI 断言直接检查唯一标记。四次成功后 `history` 对照 Web 的 `phones-synced`，刷新后取 `after-reload`。C 依次输入 `read all-messages`、`reopen`、`rename`。A 更新 `history` 后 C 输入 `read renamed`，Web 取证 `renamed`。执行 `relay_ios renamed` 与 `relay_android rename`。
- B 执行 `node --import tsx "$interop/relay-access.mjs" "$run" invite`。只使用隔离的所有者和成员账号。Web 在侧栏打开 AccessR，取证 `authorized`。执行 `relay_ios authorized` 与 `relay_android authorized`，再由 C 输入 `access`。此命令先检查有权状态，再从所有者会话移除成员。Web 取证 `revoked`，手机分别执行 `revoked`，确认旧链接无法重开。
- Web 返回 SyncR，C 输入 `file`，A 更新 `history`。Web 打开 ProofR.txt 的预览，取证 `file`，截图命名 `preview.png`，点击下载。在该标签的 `preview_status` 返回值中找本次下载，核对文件名及长度，按返回的磁盘路径将下载文件原样复制至 `$run/web/Proof$code.txt`。校验器会分别检查落盘内容和接口响应。执行 `relay_ios file` 与 `relay_android file`。

1. Web 再建 `CleanR`，只发 `TransientR` 一次。回复完成后在 A 输入 `audit created`，生成 `remove.json`。保存 `to-remove.png`。B 执行 `relay_ios before-remove` 和 `relay_android before-remove`。两个应用保持在前台。Web 右键该 Bot 进入确认框，C 输入 `deletion`，见 Ready for Web deletion 后立即在 Web 确认，不能提前关闭或重启桌面窗口。
2. 在 A 输入 `audit removed`。Web 取证 `deleted-requests`，同时保存 `removed.png`。B 执行 `relay_ios removed` 和 `relay_android removed`，此处必须从前台回到收件箱。iOS 检查完才会关闭。不使用重启规避仍可见的消息。Web 从 Chief 发出 `RetainedR`，待回复后核对会话。
3. 依次执行 B 的 `relay_ios sign-out` 和 A 的 `audit ios`，B 的 `relay_android restored`、`relay_android sign-out`、`relay_android quit` 和 A 的 `audit android`，C 的 `logout`、`quit` 和 A 的 `audit desktop`。Web 退出前后分别取证 `signed-in`、`signed-out`，后者附同名截图。A 输入 `audit web`。每次数据库审计只接受当前阶段的会话数，另计一个控制端注册会话。不能在旧账号或旧模拟器会话重放。
4. 关闭本轮 T3 标签页。A 执行 `finish`，等测试栈退出并检查 private 目录已删除。B 执行下方校验命令。失败时保留原记录和 stderr，缺命令、截图、JUnit、操作次数、顺序或状态不符均须排查，不能补写成功状态。JUnit 或原生调试目录可能含临时输入，只能保留在本机。异常中止时仅退出本轮应用、C 和 A，A 使用 `quit`，确认本次数据库容器已回收。

```bash
node --import tsx "$interop/verify-relay.mjs" "$run" > "$run/verification.json"
node --import tsx "$interop/check-relay-control.mjs" "$run" > "$run/negative-control.json"
```

### 桌面隔离与意外退出

在 Linux 上，使用已装好本平台依赖、构建完成且能通过回环访问同一 API 和网页的副本。用以下方式启动独立 X11 虚拟显示器，保持同一终端和用户数据目录。以合成账号测试时不要连接真实桌面会话。跨系统的 node_modules 包含不同平台的可选原生模块，优先在目标系统上按锁文件安装。容器内使用同一测试目录名，挂载可写的仅限本轮资料，核实回环地址可达后再进行登录。

```bash
xvfb-run --auto-servernum --server-args="-screen 0 1500x1050x24 -nolisten tcp" \
  node --import tsx "$interop/relay-desktop.mjs" "$run"
```

测试窗口禁用焦点和鼠标事件。退出时检查 `electron-exits.jsonl`。只有控制器要求关闭、退出码为零且没有信号才算成功。遇到系统请求提前退出时记录原失败，再换用隔离显示器重测，不阻止系统关闭应用。

## F01.R 已打开的共享附件

使用全新的 X01.R 默认栈、变量和客户端。R 表示本轮的六位 code。终端 A 观察后端，B 驱动手机并执行取证命令，C 运行 `relay_desktop`。所有者和成员都是本轮的合成账号。

1. T3 独立标签登录、新建指定的 Bot，发送一次 `BrowserR`，等回复后 A 执行 `history`。B 在两台设备分别执行 `relay_ios account-start`、`relay_android login`。C 登录后输入 `rename`，A 再执行 `history`，C 执行 `read renamed`。
2. B 执行 `node --import tsx "$interop/relay-access.mjs" "$run" invite-file`。所有者在新空间创建 Bot 并发文件。成员在 Web 中打开 AccessR，点 `ProofR.txt` 的预览，看到 `SampleR`。保存 Web 的 `authorized` 记录和同名截图。B 执行 `relay_ios shared-preview`、`relay_android authorized`。必须在三个客户端已打开预览时再继续。
3. C 输入 `access`。它会在桌面上打开相同附件，通过所有者的产品入口移除成员，并检查撤权后的显示和访问状态。此时禁止手动关闭其他窗口的预览或刷新。B 执行 `relay_ios shared-closed` 和 `relay_android revoked`。两端先检查正文消失，再通过原链接验证无法进入。Web 同样检查原预览消失、没有原共享消息，保存 `revoked` 记录及截图。
4. C 执行 `read retained`，在 Web 打开 SyncR 并验证先前的消息，保存 `renamed` 记录和同名截图。B 依次执行 `relay_ios account-end`、`relay_android sign-out` 和 `relay_android quit`。C 输入 `logout`、`quit`。Web 保存 `signed-in`、界面注销、保存 `signed-out` 记录及退出截图。关闭标签。A 输入 `finish-preview`，确认正常退出后执行校验。

```bash
node --import tsx "$interop/verify-preview.mjs" "$run" > "$run/preview-report.json"
node --import tsx "$interop/check-relay-control.mjs" "$run" --preview > "$run/preview-controls.json"
```

## SEC06 让降权发生在已打开的活动日志中

使用 X01.R 的专用安装、T3 隐私窗口、独立桌面显示器和三个终端。A 执行 `bash docs/testing/cross-platform/run-reconnect.sh --roles`，B、C 按新目录设置相同的变量和函数。服务只使用合成账号和仓库的离线集成提供方。以下 R 表示 plan.json 内的六位标记。

1. T3 在本地 5195 端口登录。通过页面新增 RelayR，向它发送 BrowserR，等回复结束后 A 输入 `history`。C 执行 `relay_desktop`。B 执行 `relay_ios account-start` 和 `relay_android login`。三端都应读到已有的个人会话。C 输入 `read role-before`，核对原始消息编号、顺序和界面。iOS 在 role-activity 开始时冷启动并核验保存的会话，然后再打开组织日志。权限变更过程中不得重开应用。
2. A 输入 `role invite`。另一位合成用户创建 StudioR、邀请主账号、接入离线应用并创建 ReviewR 空间。主账号升为管理员。C 输入 `role activity`，B 在两台设备分别执行 `relay_ios role-activity`、`relay_android role-activity`。T3 从账户菜单的组织列表切换到 StudioR，等空收件箱出现，从账户设置进入组织，在标题菜单打开活动日志。确认创建事件对应 ReviewR。
3. 下表每行都要等前一行的设备验证、日志和截图完成。Web、Electron 全程保持同一份文档，两个手机在第一次降权时保持原活动日志打开，在第二次降权时保持集成页面打开。不要用重新进入页面或切换前后台触发刷新。

| A 的命令               | C 的命令               | 两部手机各自运行的子命令 | T3 实测和记录                                                   |
| ---------------------- | ---------------------- | ------------------------ | --------------------------------------------------------------- |
| 上一步的 `role invite` | 已执行 `role activity` | 已执行 `role-activity`   | 有本人加入和所有者创建活动，保存 role-activity                  |
| `role member`          | `role limited`         | `role-limited`           | 只有本人可读记录，保存 role-limited                             |
| `role admin`           | `role admin`           | `role-inventory`         | 活动重新出现，保存 role-admin。手机集成可见一名已连接成员       |
| `role demote`          | `role demote`          | `role-denied`            | 创建记录再次消失，保存 role-demote。手机不再显示集成清单        |
| `role remove`          | `read retained`        | `role-personal`          | 原组织日志已关闭后关闭设置，打开个人 RelayR，保存 role-personal |

4. 每个 T3 标签按 X01.R 的方式执行 `relay_web <标签>` 输出的只读表达式并用 `--save` 存回。截图保存为 `web/<标签>.png`。Web 执行 signed-in、原生菜单退出、signed-out 并保存退出图。桌面输入 `logout` 和 `quit`，B 执行 `relay_ios account-end`、`relay_android sign-out`、`relay_android quit`，A 输入 `role finish`。
5. 运行 `node --import tsx "$interop/verify-roles.mjs" "$run" > "$run/roles-report.json"`。它逐阶段核对来自每个客户端的真实读取、Web 文档、桌面 PID、手机 XML 与执行命令、角色和会话。首条消息可能是新建 Bot 的引导选项。数据库必须证明它属于同一会话、只含一个 choice 块且没有关联运行。另两条必须是同一个已完成运行的用户消息和回复。启动失败或改用已有客户端继续执行的轮次只能作诊断。
6. 执行 `node --import tsx "$interop/check-relay-control.mjs" "$run" --roles > "$run/role-controls.json"`。只在副本上保留降权前的敏感事件、改变页面时间原点、删去个人历史中的一条回复或抹去手机刷新记录。六类错误必须落在预定断言上，恢复后重新验证原件。

## A01.R 表单注册、改密与重登

使用上节的专用设备和三个终端。清理前一轮栈后，A 执行 `bash docs/testing/cross-platform/run-reconnect.sh --account`。B 和 C 为新的目录重新设置变量及函数。测试栈不会为此旅程预先注册或代用户登录。A 依次接受 `registered`、`active`、`changed`、`resumed` 和 `signedOut`，每一步都检查真实的数据库状态。操作前确认地址始终是本次回环服务。

1. T3 在新的隐私标签打开 `http://127.0.0.1:5195/sign-up`。保存空表单图 `web/signup.png`，用合成名称和 `private/account.json` 的一次性资料注册。完成引导，从创建菜单新增 `plan.json` 中的 Bot。以同文件中的六位 code 代替 R，发送 `BrowserR` 一次并等回复。A 输入 `registered`，应有一个会话。用上节方法读取并保存 Web 的 `account-before` 回执和同名 PNG。
2. B 执行 `relay_ios account-start` 和 `relay_android login`。C 执行 `relay_desktop`，打开 Bot 后输入 `read before`。检查两个手机的历史与桌面的消息顺序。A 输入 `active`，应有四个会话。从此保持 C 进程运行。所有凭据只从本次私有目录读入，不写入输出。
3. Web 从账号菜单进入账号设置的改密表单，当前密码取自 `private/account.json`，新密码取自 `private/replacement.json`。提交一次并等待成功，A 输入 `changed`。此时四个旧会话均应失效，只保留一个替代会话。A 通过后才会更新供其他客户端读取的临时资料。Web 回到原 Bot，保存 `account-after` 回执与截图。
4. C 输入 `rejoin`。B 分别执行 `relay_ios account-return` 与 `relay_android return`。三端先重载或重启，必须先显示登录页面再登录。不得重装、清除应用数据或在失效判定前主动注销。A 输入 `resumed`，应有四个新会话。
5. B 执行 `relay_ios account-end`、`relay_android sign-out` 和 `relay_android quit`。C 输入 `logout`，等待通过后输入 `quit`。Web 依次取证 `signed-in`、通过界面退出、取证 `signed-out` 和保存同名退出图。关闭专属标签。A 输入 `signedOut`，等到会话清零且进程正常结束。在 B 执行下面的校验。中途故障应保留原始失败轮次，先关闭专用客户端，再在 A 输入 `quit`，重新验收另建空栈。

```bash
node --import tsx "$interop/verify-sessions.mjs" "$run" > "$run/sessions-report.json"
# 仅在前一步通过时执行 A01.V。输入文件保持只读。
node --import tsx "$interop/check-relay-control.mjs" "$run" --sessions > "$run/session-controls.json"
```

## M01.R 丢失真实发送响应与四端恢复

另开空栈，复用 X01.R 的终端 A、B、C 和函数。Web 只在 T3 独立隐私标签中操作。移动端分别用 Maestro 和 APKsim。桌面从后台进程执行。下文 R 代表 `plan.json` 中的 code。每个步骤必须看到上一条命令的完成信息。A 的 `Not accepted`、C 的 `Step failed` 都是未通过，不能从文件名或进程尚存推断成功。

1. 在 Web 登录并新建 `RelayR`，进入聊天，在 C 运行 `relay_desktop`。两个窗口从此保持在原会话。A 在 `status` 确认订阅后输入 `drop web`，Web 只发送一次 `BrowserR`。A 在看到两次请求、第一次 dropped 和第二次 delivered 且回复完成时输入 `retry`。这条命令只核对回执。它不会发消息。若页面明确显示失败且保留原草稿，先重载确认，再提交这份未改动的草稿。已收到回执时不能手工再发。C 输入 `read browser`，Web 做 `retry-web` 取证。
2. B 执行 `relay_ios sign-in`。A 确认活动订阅后输入 `drop ios`。B 执行 `relay_ios send`。A 检查 `status` 和 `history`，C 输入 `read iphone`，Web 做 `retry-ios` 取证。B 执行 `relay_ios retry` 验证重开。A 在当前提交得到第二次回执后输入 `retry`。保存的两份尝试必须是同一 nonce 和 runId。
3. B 执行 `relay_android login`，A 输入 `drop android`，B 执行 `relay_android send`。重复上一步的 A 核对，C 读出命令改为 `read android`，Web 用 `retry-android`，B 用 `relay_android retry`。桌面进程号和两个页面的时间原点必须各自稳定，且两端都按原顺序新增一对消息。不得刷新来触发接收。
4. A 输入 `cut web desktop`，确认 Web 已离线后，在 C 输入 `rename`。A 输入 `drop desktop`，C 输入 `retry` 发送 `GapwebR`。桌面记录自动恢复或失败后重载原草稿的路径。A 在 `status` 确认桌面提交已恢复后，先在 Web 取证 `web-offline` 及同名 PNG，核对旧名称和旧序列。随后 A 验证 `retry`，在拒绝计数增加后用 `restore` 恢复 Web，等待同一页面出现新名字和回复后输入 `check`。C 输入 `read retry`，Web 做 `retry-desktop` 取证。
5. 按顺序执行 `relay_ios restore`、`relay_android restore`、C 的 `reopen`，重载 Web 并取证 `retry-restart`。A 用 `receipts` 核对 4 个独立客户端、4 份提交、4 个运行、4 条回复，最多允许一张首条选择卡，重开后历史完全一致。
6. Web 删除本轮改名的 Bot。进入原始 Chief 发送 `RetainedR`，等回复完成，A 输入 `closed removed` 并保存 Web 端 `retained.png`，C 输入 `removed`。B 依次执行 `relay_ios end-session` 和 `relay_android end-session`，每次后 A 分别执行 `closed ios` 和 `closed android`。随后 B 执行 `relay_android quit`。
7. Web 依次做 `signed-in`、退出、`signed-out` 取证。生成取证表达式时使用 `relay_web signed-in --retained` 或 `relay_web signed-out --retained`，保存时仍用 `--save`。保存 `signed-out.png` 后 A 输入 `closed web`。C 输入 `logout`，成功后输入 `quit`。等桌面退出后，A 输入 `closed desktop`。检查栈正常退出、临时目录已移除，然后在 B 校验。

```bash
node --import tsx "$interop/verify-retries.mjs" "$run" > "$run/retry-report.json"
node --import tsx "$interop/check-relay-control.mjs" "$run" --retries > "$run/retry-controls.json"
```

消息对照会在两个回执副本同步增加一次运行，另测界面乱序、擅自刷新和缺少离线拒绝。预览对照分别验证残留正文、撤权后仍可下载、页面未按规则返回。每项都核对具体失败断言及恢复后原件的摘要。

每次 Web 取证使用 X01.R 的同名步骤的只读表达式、`--save` 和同名 PNG，记录保存在 `web/`。浏览器自动重发与显示草稿后手动重发分开记录，CI 的特定断网用例另要求出现草稿和重载恢复。不要通过重复点击触发恢复。APKsim 首次按 APK 路径安装，重启使用同一实例的 `run com.rakazo.app`，校验绑定的 APK 摘要。仅诊断时才使用 `relay_android launch` 或 `relay_android confirm-login` 继续已中断的步骤。完整校验要求 `android/attempts.jsonl` 与完成记录逐项对应，两个 Electron 进程均应按指令、无信号、零码退出，每个 Maestro 步骤首次完成。

APKsim 在登录完成后中断且从未发送时，只有同一服务器、原实例、同一 APK、有本轮登录前截图和已登录聊天标记时才能执行 `relay_android confirm-login`。已经登录的进程崩溃后，可显式用 `APKSIM_RENDERER=software relay_android launch` 重新拉起停止的原实例。必须重新执行受阻的读回或重启检查，严禁重做已提交的发送。恢复操作会保留失败判定，完整重测应使用新栈。所有安卓调用仍由 `ANDROID_CLI_APKSIM=1 android apksim` 完成。

## X02 在同一台服务器接续真实模型对话

准备一个本机运行、已加载权重的 Chat Completions 服务。模型服务仅监听回环地址，禁止转发给收费提供方。选用已经缓存的模型，关闭在线下载。记录权重版本、服务进程和启动参数，保留不含请求正文的模型用量日志。Web、API 分别使用本机 5195 和 3195 端口。关闭占用这两个端口的本轮测试实例后再开新轮次。

1. 准备前文的 iOS 独立包和 Android QA APK。先决条件包括 Docker、Java、Maestro、Android CLI 和 Python 3.11 以上。用第一个终端启动服务，等到 `Ready`。服务脚本构建两个客户端，创建一次性 PostgreSQL、合成用户和 Chief，使用产品的模型连接接口。保留交互终端。

   ```bash
   umask 077
   export MODEL_ID='<本机已加载的模型 ID>'
   bash docs/testing/cross-platform/run-real-model.sh http://127.0.0.1:8285/v1 "$MODEL_ID"
   ```

2. 在第二个终端把 `run` 设成首个终端打印的绝对路径。所有客户端通过界面使用该目录的 `private/account.json`，禁止将其打印、存入命令历史或提交。按 `rounds.json` 顺序每端只提交一次对应的 `prompt`。只在首轮提供随机代码。每个客户端看到精确的 `expectedReply` 后再继续。每端完成后在首个终端输入 `inspect`。每次只应增加一个成功回执，当前运行应为 `completed`。开场引导卡不算业务问答。

   ```bash
   umask 077
   run="$PWD/.tmp/real-agent.<本轮编号>"
   export MODEL_ID='<与首个终端相同的模型 ID>'
   export INTEROP_IOS='<本轮专用 iOS 模拟器 UDID>'
   export PATH="$HOME/.maestro/bin:$PATH"
   export JAVA_HOME="$(/usr/libexec/java_home)"
   export MAESTRO_CLI_NO_ANALYTICS=1 MAESTRO_DRIVER_STARTUP_TIMEOUT=180000
   export JAVA_TOOL_OPTIONS='-Xmx512m -XX:ActiveProcessorCount=2'
   client=apps/web/e2e/interop/real-client.mjs
   apk='<本次安装的已签名 Android APK 绝对路径>'
   instance="rakazo-qa-$(basename "$run" | cut -d. -f2 | tr '[:upper:]' '[:lower:]')"
   run_rakazo_apksim() {
     ANDROID_CLI_APKSIM=1 python3 docs/testing/cross-platform/real-apksim.py "$1" \
       --run "$run" --instance "$instance" --url http://127.0.0.1:3195 --apk "$apk"
   }
   ```

3. Web 使用 T3 Code 的浏览器。先检查浏览器状态，新建独立的无痕标签页，打开 `http://127.0.0.1:5195/sign-in`。进入个人空间的 Chief，核对没有本轮消息再发第一条。只读提取 transcript 的 `[data-message-id]` 行及其用户或助手气泡，保留引导卡的 ID。现场、重新加载、关闭后以同一浏览器配置重开各读一次。保存 `web/live.png`、`web/reopened.png` 与 `web/result.json`。保留登录态。

   在 T3 的专用标签执行 `node apps/web/e2e/interop/read-real-web.mjs` 打印出的只读表达式。将每次实际返回的 `messages` 与 `draftEmpty` 对象原样存到对应阶段，详情见第 8 步。此脚本会拒绝其他站点和角色不明的消息。不要把测试账号、浏览器存储或认证响应写入 Web 回执。

4. Electron 采用独立用户目录，窗口忽略指针且不可聚焦。以下命令只运行指定模型的实际交互，常规 Playwright 套件仍交给 CI。记录打印的 `send-*` 目录名。发送后自动重启并比较两次的消息 ID 顺序。

   ```bash
   node --import tsx "$client" "$run" desktop
   ```

5. 停掉本轮模型进程，确认旧端口释放，以相同权重和参数重启。记录新进程，确认服务就绪。保持 API 和数据库运行。用 Maestro 在 iOS 发送第三条，记录 `send-*` 目录。验证上一端的回复、草稿、发送后的位置和重启回读。只有 `com.rakazo.app.interop` 可以自动退出之前的 QA 会话。重复一次冷启动再进行 Android 测试，每次只允许一次业务推理，模型列表请求只用于检查就绪。

   ```bash
   node --import tsx "$client" "$run" ios
   ```

   如果操作中断，先在控制台输入 `inspect` 并核对 `sends.json`。第三条已受理时禁止再次发送。只有两条时，检查屏幕和失败阶段。如果独立 QA 应用恢复了与本轮输入逐字符相同的未发送草稿，Maestro 会在编辑框中清掉该草稿，再检查会话中不存在本轮文本。其他草稿应停下排查，不要清空未知数据。

6. Android 使用独立的无窗口 APKsim 实例，等价入口为 `ANDROID_CLI_APKSIM=1 android apksim -- "$apk" --headless --instance "$instance"`。驱动在 macOS 上把同一安装包的系统库名映射在本轮目录中。多套 CLI pack 并存时，将 `APKSIM_HOST_LIB64` 指向当前 pack 的 `apksim/lib/apksim/host/lib64`。不更改全局库路径。确认自定义地址后才进入登录表单。登录和打开 Chief 可以提前完成，必须等到 iOS 的回复可见才发送。

   ```bash
   run_rakazo_apksim launch && run_rakazo_apksim login
   run_rakazo_apksim inspect
   run_rakazo_apksim send && run_rakazo_apksim restart &&
     run_rakazo_apksim verify && run_rakazo_apksim inspect
   ```

   若登录后 APKsim 控制通道中断，先确认本轮实例已退出，再用原参数 `run_rakazo_apksim launch`。只有应用已登录且能显示本次 Electron 或 iOS 的精确回复，才可执行 `run_rakazo_apksim confirm-login`。它要求同一实例、APK、回环地址和输入凭据前的服务器截图，保留恢复截图。已经有 `login.json` 或 `send-attempt` 时禁止补录登录。发送中断时，保留失败和 `send-attempt`，只用 `inspect` 和 `verify` 读回。即使服务器已受理，也不能把失败的发送脚本计作通过。

   APKsim 的视图树把同一文本同时列为原生节点和虚拟辅助功能节点。按原生节点计数，完整输入匹配后才可点击发送。将结果登记在 APKsim 栏。标准 Android 模拟器另可用 `node --import tsx "$client" "$run" android` 和 `INTEROP_ANDROID=emulator-N` 运行同一套 Maestro 业务断言，需独立轮次和 3195 端口转发。禁止两个驱动对同一轮重复发送。

7. 在首个终端输入 `inspect`，确认四次发送均已完成，运行下面的只读故障对照。随后在首个终端输入 `verify`，等到 API 在原库上重启且两份回执相同。停止本轮模型服务，确认各端仍可读回。下面两个客户端命令会打印各自的 `verify-*` 目录名。若 APKsim 已退出，使用 `launch` 读取原实例的数据，再执行 `verify` 和 `inspect`。

   ```bash
   node apps/web/e2e/interop/check-real-history.mjs "$run" "$MODEL_ID"
   # 首个终端完成 verify 后再执行以下命令
   node --import tsx "$client" "$run" desktop --verify
   node --import tsx "$client" "$run" ios --verify
   run_rakazo_apksim restart && run_rakazo_apksim verify && run_rakazo_apksim inspect
   ```

8. 在 T3 原有浏览器配置中新开无痕页，重开 Chief 并重新加载。保存 `web/after-api.png` 和 `web/verify.json`。每次都从实际 DOM 收集，不得用预期数据构造页面结果。两份 Web JSON 顶层都记录 `status` 与 `checks`。初次记录 `sendAttempts` 和 `checks.live`、`checks.refresh`、`checks.reopen`。重启后记录 `restoredWithoutSignIn` 和 `checks.reopen`、`checks.refresh`。每个检查点必须记录实际的 `draftEmpty` 和有序 `messages`，每行保留从零开始的 `index`、`id`、`role`（`user` 或 `assistant`）和 `text`。检查点均成功才填 `status=passed`。

9. 全部回读后，在第一个终端输入 `finish`。确认测试栈退出并删除临时登录文件及 `private/desktop-profile`。保留合成历史快照供只读比对。当前校验器还需要三个桌面进程的启动与主动关闭回执，及 Android 每次尝试和完成记录。早期工件以当时验证器结果为准，禁止补造缺项。下方命令选用实际成功的目录名，保留首跑失败目录。校验器按数据库顺序检查 Web 与 Electron，按步骤、截图、进程回执和文本检查移动端。

   ```bash
   node --import tsx apps/web/e2e/interop/verify-real-clients.mjs \
     "$run" "$MODEL_ID" 'send-<桌面编号>' 'verify-<桌面编号>' 'send-<iOS编号>' 'verify-<iOS编号>' \
     > "$run/client-evidence.json"
   ANDROID_CLI_APKSIM=1 android apksim -- ctl "$instance" quit
   ```

遇到故障先在首个终端输入 `inspect`，再核对 `sends.json`、聊天历史和设备步骤。已提交或状态不明时仅回读，不能重发或删除防重标记。中止用 `quit`，重测用新的目录和账号。Maestro 运行日志和浏览器存储可能含凭据，只能保存在本机访问受限的目录。工件对外提供前重新检查并脱敏。

### X02.F 真实额外提交对照

在独立测试栈完成第 1 至 6 步，先输入 `verify` 证明四轮正确并重启 API。保持模型在线，使用 T3 的测试页在同一线程再次发送第 4 轮的原文一次。等待新增的一问一答。不能仅搜索已有的相同回复。将第 3 步的只读表达式返回值原样保存为 `web/fifth.json` 并截图。输入 `inspect` 检查五个完成的运行，再输入 `verify`。此时服务必须在消息数量断言失败并返回非零。保留运行日志，执行下列校验。

```bash
node apps/web/e2e/interop/verify-real-duplicate.mjs "$run" "$MODEL_ID"
```

脚本要求第五个运行、不同的提交编号、精确重复的内容、两条持久记录和模型用量全部存在，且原四轮同时匹配重启前后的干净回执。回收此轮模拟实例，从第 1 步使用新账号完成一轮正常验证。故障和恢复目录必须分开。

## P01.R 用打包版 Electron 核对结账回跳

需要全新检出、匹配本机架构的未发布 Linux 包、支持 host 网络的 Docker、备用 3195 与 5195 端口。不要用真实商户、商店账号或个人浏览器配置。先用 Linux 构建机运行下列命令。依赖必须包括目标架构的 Koffi 变体，跨平台打包前核对锁文件和解包目录。

```bash
pnpm install --frozen-lockfile
pnpm --filter @rakazo/desktop build
VITE_DEFAULT_UI_LOCALE=en pnpm --filter @rakazo/web run build
out="$PWD/.tmp/qa-package"
(cd apps/desktop && CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --dir --linux --publish never -c.directories.output="$out")
version=$(node -p 'require("node:module").createRequire(require.resolve("tsx"))("esbuild/package.json").version')
docker build --build-arg "QA_UID=$(id -u)" --build-arg "ESBUILD_VERSION=$version" -t rakazo-qa-checkout:local - < docs/testing/cross-platform/checkout/Dockerfile
bash docs/testing/cross-platform/run-checkout.sh server
```

1. 终端一保留服务。把输出的目录存入第二个终端的 `run`。确认只有本轮库和合成账号。匿名购买应返回 401，首单经离线提供方过期，刷新后应保持零入账。等待 `Checkout ready`。使用未发布目录，例如 `app="$PWD/.tmp/qa-package/linux-arm64-unpacked"`。x64 通常为 `linux-unpacked`。
2. 终端二执行 `bash docs/testing/cross-platform/run-checkout.sh desktop "$run" "$app"`。启动器使用非特权只读容器、独立主目录、临时 XDG、Openbox 和 Xvfb。关闭 Playwright 的强制焦点模拟，要求窗口确实先失焦。桌面只允许将模拟器的 .invalid 地址交给本地记录器，不请求该地址。等待 `System browser handoff captured`。
3. 终端一输入 `complete`。脚本先核对一个月度订单、零余额和零分录，再让仓库的离线提供方完成结账。用 T3 新建未登录隐私页，仅打开 `$run/callback.json` 中的 5195 回环地址。检查标题与唯一链接，保存该页截图到 `$run/web/callback.png`。不要在宿主系统点击协议链接。在该标签页读取以下表达式。

```js
(async () => {
  if (
    location.href !==
    "http://127.0.0.1:5195/integrations/callback?checkout=success"
  )
    throw Error("Wrong return page");
  const response = await fetch("/rpc/me", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ json: {} }),
  });
  const links = document.querySelectorAll("a");
  if (links.length !== 1 || response.status !== 401)
    throw Error("Check the browser profile");
  return JSON.stringify({
    status: response.status,
    visible: document.visibilityState,
    heading: document.querySelector("h2").innerText,
    href: links[0].getAttribute("href"),
  });
})();
```

4. 将实际返回的对象保存为 `$run/web/callback.json`，关闭本轮标签页。终端二输入 `return`。只接收已验证的 `rakazo://billing`。Linux 通过 xdg-open 启动第二个包进程，原窗口应重新出现并获焦，观察真实刷新响应、付费状态和设置页。浏览器到 Linux 桌面的链接采用文件传递，未测试宿主系统默认应用关联。
5. 终端一输入 `verify`，核对一笔过期、一笔成功，真实账本仅一条已确认分录、余额 20、待处理标志清除。终端二输入 `restart`，等不同 PID 的客户端读回相同数据后输入 `quit`。终端一输入 `finish`，验证重放未重复入账。随后延迟一份原始提供方响应，先交付全额争议，再交付旧响应，核对余额仍为零、扣留 20 和同一分录。核查 7 张图和跨端回执后销毁临时库和配置。只有两个进程都正常退出，且有 `finish.json` 和 `desktop/processes.json` 才能判定成功。中止用 `quit`，提前结束记失败。若进程被强制中断，清理本次目录的 private 子目录。

## Web、Electron 与 CI

常规 Web、营销站和 Electron Playwright 套件统一通过仓库 CI 执行。检查合并测试提交和 PR 头提交，保留分片报告的测试总数、失败列表、跳过原因和波动项。构建或环境初始化失败按受阻记录，缺失报告不能算通过。PR 清单已经包含在扩展清单内。营销站 iPhone 视口归为浏览器。

- 本仓库的 `qa/cross-platform-*` 分支开 PR 时，[CI](../../../.github/workflows/ci.yml) 会用 GitHub 执行现有 Test suites，包含生产构建中的 Electron smoke，并把已有 Web E2E 工作流切换到完整清单。按原有路径过滤决定哪些任务适用。普通 PR 与外部仓库分支保留原规则。安装了 Depot 的仓库可能同时产生两套检查，按运行 ID 分开记录。
- [Playwright](../../../.github/workflows/playwright.yml) 也支持 Actions 的 Run workflow。手动运行的范围较小。完整模式在六个产品分片之外分别执行 pages 和 page-browser。确认分支、PR 头提交和实际检出提交，逐项记录分片、营销站与独立任务。这里不启用历史看板发布。
- [Electron smoke](../../../.github/workflows/test-suites.yml) 位于 Production builds，检查上游事件及路径筛选。该文件只有 workflow_call，不能单独派发。跳过、未运行、超时及其他提交的成功结果均不作为当前代码通过。
- [iOS 模拟器构建](../../../.github/workflows/mobile-ios-simulator.yml) 生成无签名构建。它不含登录业务判定。Android 截图工作流含发布步骤，本轮本机业务验收使用 APKsim，标准 AVD 作独立能力说明。远端新代码验收需要对应的远端提交，测试脚本不会提交、推送或发布。

## 试用前后的独立引导

这三组使用本机 Chrome、离线计费与私有 PostgreSQL。每次只运行一条。先等 iOS 截图目录、Web E2E 或同项目的开发服务结束。Vite 也按项目加锁，单独换端口无法隔离，禁止关闭其他使用者的服务。Web 需要空闲的 3112 和 5182 端口。iOS 需要本轮安装的专用目录版和空闲的 3110 端口，不能与图库或接管验证同时运行。请先完成 Prisma 客户端生成。

```bash
onboard=packages/testkit/src/screenshots/onboarding-gallery.ts
env -i PATH="$PATH" HOME="$HOME" LANG=en_US.UTF-8 CI=1 NODE_ENV=test \
  RAKAZO_ENV_FILE=none EXPO_NO_DOTENV=1 node --import tsx "$onboard" --isolated-release --web
env -i PATH="$HOME/.maestro/bin:$PATH" HOME="$HOME" LANG=en_US.UTF-8 CI=1 NODE_ENV=test \
  RAKAZO_ENV_FILE=none EXPO_NO_DOTENV=1 MAESTRO_CLI_NO_ANALYTICS=1 \
  SIM_UDID="$INTEROP_IOS" JAVA_HOME="$JAVA_HOME" node --import tsx "$onboard" --isolated-release --mobile
```

新目录位于 `.tmp/onboarding-qa.*/`。核对 manifest.json 中各组无 error，检查各目录的截图、plan.json、survey.json 和 iOS 的 send.json，保留 Web 录像和移动端命令记录。拒绝发送时应只有一次因缺少模型返回的 400，且 persisted 为 0。独立运行禁止复用已有输出和 CI_POSTGRES_URL。仅测试工厂准备新用户并确认实验组，页面走真实登录和问卷。结账调用本地 billing/checkout，模拟器返回结果后由 billing/refresh 入库。此路径不能证明真实支付、邮件验证码、商店回调或商店审核通过。

## 常见排障

| 现象                                  | 诊断和复现                                                                                                                                                                  |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 启动时白屏或注册入口超时              | 打开失败 Trace 的首个页面异常。检查共享依赖在浏览器是否能解析。若为 Vite 动态模块 504，保留请求和错误，使用构建模式对照。                                                   |
| Android 报 UiAutomationService 已注册 | 仅关闭本次测试持有的交互驱动，保留模拟器。让 Maestro 独占该设备的自动化连接。                                                                                               |
| 服务器不可达或手机回到登录页          | 对照 API 日志和应用内地址。新一轮更换了测试库，旧会话会失效。不要向默认 Cloud 输入测试数据。                                                                                |
| 撤权后旧会话长时间显示                | 保存移除动作、订阅拒绝、空间切换和个人空间 200 的时间顺序。用 `apps/web/src/pages/shell/use-browser-notifications.test.tsx` 和原生 `authorized.yaml`、`revoked.yaml` 复测。 |
| 断网时仍接到消息                      | 浏览器的已有订阅可能未断。联测先确认新请求失败并终止现存订阅，恢复后验证无需刷新即可读到桌面写入。                                                                          |
| 联测失败中止                          | 先留存编号目录和最后一次成功的步骤。下轮用新账号和新 PostgreSQL 容器重建，原失败不会被新结果覆盖。                                                                          |

## 平台限定测试

CI 的 Linux 进程组使用 `.github/workflows/test-suites.yml` 固定的 age 与 Deno 版本。执行时必须把 Deno 可执行文件的绝对路径放入 `TEST_CODE_MODE_DENO`，仅在 PATH 中安装时会漏掉 17 项。用 GNU awk、GNU find、GNU tar、procps 和能回收子进程的容器初始化进程。对仅在其他平台执行的分支，保留原始跳过结果，再按测试文件、全名及同名出现次序匹配补测。

```bash
TEST_CODE_MODE_DENO="$(command -v deno)" pnpm exec vitest run --project processes
# 在没有共享挂载和网络的专用 Linux 测试容器中，带 setpriv、libnss-wrapper，使用容器自身的 root 账号执行
pnpm exec vitest run --project processes packages/core/src/node/terminal-server.test.ts
# 在装有 Xcode 的 Mac 上执行
pnpm exec vitest run --project processes apps/mobile/plugins/watch-call-link.test.js
# 在可以运行 Docker 的测试机执行，使用单独的本地镜像标签
docker build -t rakazo-computer-qa:local infra/sandboxes/computer
VERIFY_DOCKER_TEAM_SCREENS=1 RAKAZO_COMPUTER_IMAGE=rakazo-computer-qa:local \
  pnpm exec vitest run --project processes infra/sandboxes/supervisor/src/team-desktops.docker.test.ts
```

## Android 原生测试与截图套件

本段对应 `.github/workflows/mobile-android-screenshots.yml`。**截图流程会清空目标应用的数据**，只可使用专为本轮创建的空白 Android 模拟器。在模拟器面板核对目标序列号后设置 `INTEROP_ANDROID`。不要给已有数据的设备执行本段。先保存 Cloud APK、构建参数和 SHA-256。本段的测试包仅连接本机模拟器主机地址，必须与 Cloud 包分开记录。CI 使用 x86_64，本机 Apple Silicon 使用 arm64-v8a。

```bash
export EXPO_NO_DOTENV=1 RAKAZO_ENV_FILE=none
export EXPO_PUBLIC_API_URL=http://10.0.2.2:3110
apps/mobile/android/gradlew -p apps/mobile/android --no-daemon \
  :rakazo-notifications:testDebugUnitTest :rakazo-live-audio:testDebugUnitTest
apps/mobile/android/gradlew -p apps/mobile/android --no-daemon \
  :app:createBundleReleaseJsAndAssets --rerun :app:assembleRelease -PreactNativeArchitectures=arm64-v8a
# 用设备面板把上一步的专用 APK 安装到空白模拟器。保持系统为英语
bash docs/testing/cross-platform/run-android-screens.sh
```

测试沿用 Testkit 的 PostgreSQL 创建与释放流程，未传入外部数据库。应用通过 `10.0.2.2:3110` 访问回环服务，主机辅助接口使用 `127.0.0.1:3111`。保留 `.tmp/android-screens.*/` 的 HTML、截图、日志和成功标识。失败时保留最先失败的步骤，后续未执行流程标记受阻。原生模块的记录在 `apps/mobile/modules/<模块名>/android/build/test-results/testDebugUnitTest/`。恢复标准 Cloud 构建和默认地址后再开始另一轮互通测试。

### N07 使用 APKsim 切换和删除合成组织

在仓库根目录使用当前构建的测试 APK，确保 3110 端口空闲。脚本创建临时 PostgreSQL 和账号，只在确认测试账号已登录、Work 已被选中后删除该组织。正常结束会关闭本轮实例并清理数据。

```sh
apk="$PWD/apps/mobile/android/app/build/outputs/apk/release/app-release.apk"
env -i PATH="$PATH" HOME="$HOME" LANG=en_US.UTF-8 CI=1 NODE_ENV=test RAKAZO_ENV_FILE=none \
  EXPO_NO_DOTENV=1 ANDROID_CLI_APKSIM=1 node --import tsx apps/web/e2e/interop/apksim-organizations.mjs "$apk"
```

检查打印目录下的 `events.json`、`result.json` 和 `android/40-*` 至 `android/47-*`。弹层下方会显示同名行，驱动比较打开菜单前后的节点边界。禁止按全局首个同名行点击。带标准仪器驱动的 Android 用例仍为 `apps/mobile/.maestro/organizations.yaml`，两个执行器分开计数。

## 隔离备份演练

```bash
bash docs/testing/cross-platform/check-backup.sh
```

脚本只把仓库备份、恢复脚本、基础 Compose 和两份测试源码复制到本轮私有目录。它从空环境创建具有独立项目名和独立卷的 PostgreSQL 18 服务，仅向回环地址映射随机端口。执行本地迁移后，运行原有的 `compose.backup.test.ts`，最后删除本次 Compose 服务和卷。检查 `.tmp/backup-qa.*/report.json`、`vitest.log` 和 `migrations.log`。通过条件是表结构可恢复到旁路库，且错误的 COPY 输入必须以 psql 状态 3 终止。仅覆盖数据库导出和事务导入，未演练用户目录、对象存储和切换线上数据库。不要把这条命令替换成在个人工作区直接设置 `VERIFY_COMPOSE_BACKUP`。

## 截图场景复现

先在仓库根目录运行 `RAKAZO_ENV_FILE=none pnpm db:generate`。两个本机包装脚本直接调用对应 pnpm 命令中的 Testkit 入口，并在外层创建和销毁独立的 PostgreSQL 容器。Android 和 iOS 使用同一个 3110 端口，务必逐次运行。

```bash
# Android 全部场景
bash docs/testing/cross-platform/run-android-screens.sh
# 仅查指定入口，语言场景自行登录
bash docs/testing/cross-platform/run-android-screens.sh screenshots
bash docs/testing/cross-platform/run-android-screens.sh ui-locale-zh-tw

# 只为 iOS 本机图库生成独立 Release
bash docs/testing/cross-platform/build-ios-isolated.sh --catalog
# 在设备面板安装打印出的 .app，确认包名为 com.rakazo.app.catalog
bash docs/testing/cross-platform/run-ios-catalog.sh auth onboarding thread thread-errors
bash docs/testing/cross-platform/run-ios-catalog.sh
```

Android 的 `summary.json` 逐项包含成功、失败或受阻状态。独立场景在某步失败后继续执行。语言场景独立登录。宽屏尺寸恢复失败会阻塞后续场景。iOS 的 `manifest.json` 逐组列出实际输出和失败步骤。只选部分场景的结果不能证明全集通过。

两套图库在一次调用内共用本次的离线数据，按目录顺序执行。独立复现时每次只传一个场景名，每次会新建数据库，无需先运行其他场景。每个场景通过后，校验器核对所有已完成的截图步骤、实际 PNG 数量与名称、格式和尺寸。iOS 还比较展示图和 Maestro 原图的每个字节。可选系统弹窗没有出现时，记录中的相应分支未执行，不能据此声称验证了该弹窗。

选中 auth 时，驱动还调用 `node docs/testing/cross-platform/verify-ios-auth.mjs .tmp/ios-screens.<本次目录后缀>`。它只读取该次 run.log，要求两张截图之间有服务端拒绝错误凭据的事件，再统计进入自定义地址期间被拒绝的空间、电脑和通知请求。缺少标记、缺少实际拒绝记录或反复恢复均失败。保留 auth-requests.json。要复现 QA-X67，先在目录版登录并打开会话，在同一安装上保留数据重跑 auth。服务端每轮使用新的测试库。

iOS 的本机图库使用独立应用标识 `com.rakazo.app.catalog`、深链接 `rakazocatalog`、回环服务器和英语默认值。测试在本轮目录改写原有 Maestro 文件的包名和深链接，沿用仓库所有操作与断言，跳过只服务调试构建的 Metro 启停。不会清空标准包数据。不要在本轮指定发布选项。Cloud 联测使用不带 `--catalog` 的构建，包名为 `com.rakazo.app.interop`。两者的结果必须分列。

### 语音、通知与截图故障

- 启动 Maestro 前结束自己在这台测试设备上的 UI 检查会话。Android 的驱动日志如有 `UiAutomationService ... already registered`，记录受阻的场景，释放本轮持有者后重跑。勿关闭其他设备或其他人的会话。
- 原生朗读需要系统 TTS，应用中选择 This device。AOSP 若没有引擎，可在专用模拟器安装 [eSpeak NG 官方签名包](https://github.com/espeak-ng/espeak-ng/releases/tag/1.52.0) 并打开一次，在系统语音输出页确认首选引擎。本轮 APK 的 SHA-256 为 `741b46abf84d843f9b0cce80136f60ffee9b9fe591601b9701aa2a9ff99c9ddf`。仅作测试工具，无需给生产应用增加依赖。不要将语音识别或真实通话计入合成语音验收。
- 线上运行配置与截图包不要混用。变更 `EXPO_PUBLIC_API_URL` 后强制重做 JS 打包任务，核对包内地址和文件摘要。录屏只保存在本轮目录。拒绝通知权限走系统按钮标识。允许通知的演练使用单独登录。
- iOS 引导产生一条缺模型而未发出的合成消息。正常结束时由原流程删除该条测试消息并截图。若被中断，下一次登录可能提示将删除未发消息。先保留失败记录，在本轮专用 catalog 应用中确认仅有测试数据，再从测试包恢复。普通账号永远不要选择强制登录来消除此提示。
- Android 截图测试由 Maestro 分开停止、清理专用测试应用并等界面稳定后重新启动。若设备日志显示旧任务 remove-task 后刚创建的进程被终止，保留设备日志并检查驱动状态，不能把启动器截图计为成功。
- 在装有 Swift 的 Mac 上，原生组成功后会调用 [PDF 校验](check-pdf-preview.swift)，本地识别查看器截图中一次完整的合成正文。输出为 pdf-preview.txt。传入 45-sent-attachments.png 应匹配零次且退出 1，传入 46-pdf-viewer.png 应匹配一次且退出 0。其他环境需要单列此项未执行，保留原图复核。
- 分栏回归保留切换、隐藏、拖宽三帧和 `split-view.json`。复制到临时目录，用第一帧覆盖第三帧副本，调用 `checkSplitView` 应准确报出列表未变宽。恢复第三帧副本再验证一次。

### Always-on 各端试点入口

准备 Docker、Node、pnpm、生成的 Prisma 客户端和空闲回环端口 3110 与 5110。Web 和 Electron 由 QA 分支的 `Web and Electron goal permissions` 任务在隔离的 Xvfb 中执行。本机使用 `--native-only`，通过产品注册、引导与 Bot 接口创建临时账号和私聊，再由手机真实登录。测试后服务和数据库自动清理。

```bash
# APKsim 使用签名 QA APK，iOS 使用已安装的独立 catalog 包
export INTEROP_APKSIM_APK='<本机已签名 QA APK 的绝对路径>'
export INTEROP_IOS='<专用模拟器 UDID>'
ANDROID_CLI_APKSIM=1 bash docs/testing/always-on/run-goal-clients.sh --native-only
```

只验一端时取消另一端变量。标准 Android AVD 的 Maestro 路径用 `INTEROP_ANDROID=emulator-N`，与 `INTEROP_APKSIM_APK` 互斥。不得把 API 开关开启当成手机操作成功。核对各端实际触发的列表读取和空许可、无来源提示、退出弹窗与零目标写入。试点仅限本轮生成的空间。结束后移除 Worker 兼容报告，重新读取 bootstrap 须关闭能力。

输出位于日志首行所示的 .tmp/goals-ui.*。查看 results.json、分平台截图、APKsim 的 android-lists.json 及 Maestro 子目录下的 result.xml。只有脚本正常退出并生成 exit.txt 才能确认整轮结束。若新建入口显示翻译键，确认执行的是 pnpm run build 以及模板已提取。若没有入口，先核对试点所在空间、兼容性、私聊与线程，再核对授权许可。没有数据源授权时应拒绝继续，不应写入目标。

### 移动电脑控制与 Web 回读

先按部署手册生成两个测试镜像，确认本机端口 3110 空闲。使用专用截图包和专用 Android 模拟器或 iOS catalog 包。运行时会清空指定测试包的状态，不在日常账号设备上执行。以下为本地原生流程，按平台选择并依次运行。

```bash
export TOPOLOGY_APP_IMAGE=rakazo-qa-app:local
export TOPOLOGY_COMPUTER_IMAGE=rakazo-qa-computer:local
INTEROP_APKSIM_APK='<签名 QA APK 的绝对路径>' ANDROID_CLI_APKSIM=1 \
  bash docs/testing/cross-platform/run-mobile-smoke.sh android --native-only
bash docs/testing/cross-platform/run-mobile-smoke.sh ios --native-only
```

脚本创建独立 Compose 项目，使用同一回环入口代理 API 和画面。带 `--native-only` 时通过产品注册与入门接口建立账号，手机独立登录、新建 Bot、发送消息、接管和归还。首次先关闭远程画面并确认自动交还，第二次在画面顶部的关闭控件左侧点击交还。保留 01 至 06 的六张图。检查 controlFence 为 2，released 与 removed 均为 true。RPC 和数据库核对顺序、控制权与删除结果，此模式 `receivedOnWeb` 为 null。Android 指定 APK 时自动建立独立的无窗口 APKsim，结果中 driver 为 apksim。两端的脚本都验证创建、发送、接管、释放四步。若要单独验证 Android Maestro，需改用专用标准 AVD 的 INTEROP_ANDROID 并取消 INTEROP_APKSIM_APK。CI 如具备模拟器和浏览器，可去掉该参数，改由 Chrome 注册和核对网页，必须观察到网页真实消息才会记录 true。查看 `.tmp/mobile-smoke-*/` 中的 `result.json`、Maestro 的 `result.xml` 或 APKsim 的 `android/` 截图。异常后若容器仍在，先从本次日志确认项目名和归属，再只清理本项目。请勿上传录入合成口令的原始调试目录。

## 拓扑和离线电脑回放

先按[部署手册](DEPLOYMENT.md)的停机恢复演练运行。复用相同的计算机镜像，以干净环境执行 `pnpm test:computer-replay --image=rakazo-qa-computer:local`。该入口默认使用离线记录驱动真实 Chromium，不传入模型密钥或实时录制参数。真实网络、计费、供应商和签名服务保持关闭。

## 验证迁移失败时能阻止服务启动

预先完成 [D02 镜像构建](DEPLOYMENT.md)。下列两个标签与部署手册中的本地示例一致。此操作只针对测试拓扑。脚本会校验依赖状态和迁移退出码，普通启动异常无法冒充故障被正确拦截。

```bash
export TOPOLOGY_APP_IMAGE=rakazo-qa-app:local TOPOLOGY_COMPUTER_IMAGE=rakazo-qa-computer:local
bash docs/testing/cross-platform/check-migration-gate.sh
env -i PATH="$PATH" HOME="$HOME" LANG=en_US.UTF-8 RAKAZO_ENV_FILE=none \
  COMPOSE_DISABLE_ENV_FILE=1 TOPOLOGY_APP_IMAGE="$TOPOLOGY_APP_IMAGE" \
  TOPOLOGY_COMPUTER_IMAGE="$TOPOLOGY_COMPUTER_IMAGE" pnpm test:topology --skip-build
```

在 `.tmp/migration-gate.*/states.txt` 核实 migrate 的状态为 exited 29，API 为 created 且无启动时间。第二次不引用故障配置，必须按部署手册验证实际启动、API 停止后的交接和历史读取。不要把第一条命令中 Compose 的非零值当成第二条通过。

## 2026-12-31 当前 HEAD 复跑

本段对应 `c3a5eb47a529` 的一轮真实模型接力，结果见[报告](TEST-REPORT.md)。所有命令在仓库根目录执行，只使用回环地址、合成账号与本地推理。

### 开跑前的环境闸门

- 主机负载与共享库延迟必须先看：`uptime` 的 1 分钟均值超过约 12，或 `docker exec rakazo-always-on-pg psql -U rakazo -d postgres -tAc 'select 1'` 超过约 1 秒时不要开跑。本轮主机负载 44–55、平凡查询 8–35 秒时，API 事务超时并返回 500，编排器在 `inspect` 时退出（QA-X192）。其他工作流占用共享库时，等它结束，不要另起容器。
- pnpm 不在 PATH 时，用本机 pnpm 自管入口临时建一个可执行包装并前置 PATH；记录 `node -v`，本机不同 shell 分别给出 26.15.1 与 26.13.1。
- 模型缺失且 huggingface.co 不可达时，可从 ModelScope 镜像取同一仓库，再比对 `model.safetensors` 的 sha256 与 Hugging Face LFS 指针一致（本轮 `2a73c6c248601ab904e035548abd8e6abb65ea27dcb5f342fb0a8910eb44173f`）。启动 `mlx_lm.server --model <目录> --host 127.0.0.1 --port 8285`，用 `/v1/models` 确认就绪。

### 数据库与编排器

不新建容器时，在共享容器里为本轮建一个库，并把它交给 testkit（`startPostgres()` 认 `RAKAZO_TEST_POSTGRES_URL`，`CI_POSTGRES_URL` 的断言不受影响）：

```bash
db="rakazo_qa_r2_$(openssl rand -hex 4)"
docker exec rakazo-always-on-pg psql -U rakazo -d postgres -tAc "CREATE DATABASE $db"
out=".tmp/real-agent.r2$(openssl rand -hex 2)"; mkdir -p "$out"
git rev-parse HEAD > "$out/head.txt"; node -v > "$out/node.txt"
# 先按上文构建 Web，输出到 "$out/dist"
: > .tmp/qa-r2/ctl.cmd
( tail -f .tmp/qa-r2/ctl.cmd | env -i PATH="$PATH" HOME="$HOME" LANG=en_US.UTF-8 CI=1 \
    RAKAZO_ENV_FILE=none EXPO_NO_DOTENV=1 NODE_ENV=test RAYON_NUM_THREADS=2 GOMAXPROCS=2 \
    RAKAZO_TEST_POSTGRES_URL="postgres://rakazo:rakazo@127.0.0.1:5541/$db" \
    node --import tsx apps/web/e2e/interop/real-model.mjs "$out" http://127.0.0.1:8285/v1 "$MODEL_ID" \
    > "$out/stack.log" 2>&1 & )
# 等到 stack.log 出现 Ready；之后用 echo inspect|verify|finish|quit >> .tmp/qa-r2/ctl.cmd 驱动
```

首轮若在 API 启动时报 `password authentication failed for user "rakazo_app"`，是集群级的 `rakazo_app` 口令刚被别的迁移改写；重开一个新目录和库再跑一次即可。

### 四端顺序

Web 用 T3 Code 浏览器的无痕配置、真实登录表单；桌面用 `real-client.mjs … desktop`（后台窗口，不可聚焦并忽略指针）；iOS 用 `real-client.mjs … ios`；Android 用 `real-apksim.py`，实例名 `rakazo-qa-<本轮编号>`。每端只发一次，发送后先看 `sends.json` 是否各多一条。

- iOS 首次等待失败且画面是“无法连接服务器 / 重试”时，模拟器上留有上一轮指向旧端口的登录态。`sign-in.yaml` 现已识别该画面并走 `sign-out-account.yaml`；若仍失败，用账号深链接 `rakazointerop:///account` 手动签出后重跑，不要清空整个模拟器。
- iOS 回复等待上限是 180 秒（`assert-model-reply.yaml`）。主机繁忙时本地模型可能接近该上限，先降负载，不要缩短断言。
- Android 的 `login`/`confirm-login` 已修复 `binding` 未定义；`login` 中断后走 `confirm-login`，不要重复 `login`。
- APKsim 实例在发送后自行退出（droidsim 状态码 3 表示 ANR）时，服务端运行可能停在 `queued`：先查数据库 `runs` 与 `messages`，再决定是否换新栈重跑。只读回读的恢复路径是 `APKSIM_RENDERER=software … launch`，然后 `verify`、`inspect`，禁止再次 `send`。

### 构建备注

- `build-ios-isolated.sh` 解析 SPM 包时会访问 github.com。不可达时把 `QA_DERIVED_DATA` 指向已含 `SourcePackages`（openiap 4.4.1）的派生数据目录，例如 `.tmp/release-qa/ios-build`，即可越过包解析。安装用 `xcrun simctl install <UDID> <app>`。
- Android 冷构建在本机高负载下用了 47 分 40 秒；构建前确认 `apps/mobile/android` 已由 `expo prebuild` 生成，构建后记录 APK 的 sha256。

### 收尾

```bash
node apps/web/e2e/interop/check-real-history.mjs "$out" "$MODEL_ID"   # 只读，需 private/history.json
# finish 之后：verify-real-clients.mjs 带 send-*/verify-* 目录名；ANDROID_CLI_APKSIM=1 android apksim -- ctl "$instance" quit
docker exec rakazo-always-on-pg psql -U rakazo -d postgres -tAc "DROP DATABASE IF EXISTS $db WITH (FORCE)"  # 只删本轮库名
pkill -f 'mlx_lm.server'; pkill -f 'tail -f .tmp/qa-r2/ctl.cmd'
```

### Maestro 直连 APKsim（M02，已知受阻）

`android apksim -- adbd` 可以把 APKsim 注册为 adb 设备，但 Maestro 2.14.0 的 Android 驱动依赖 `am instrument … &` 后台启动与 `tcp:` 探针，droidsim adbd 只接受单条命令，`tcp:` 探针在 adb server 传输下失败，直连传输在 `deviceInfo` 时断开。不要为让 Maestro 通过而修改全局 Maestro 安装；Android 的业务断言继续走 `real-apksim.py`，同一套 Maestro YAML 在标准 AVD 上验证。
