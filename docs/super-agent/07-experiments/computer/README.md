# 复跑 EXP-08

[实验结论、分层证据和未验项目](../EXP-08.md) · [接入决策](../../04-integrations/cubesandbox.md)

在仓库根目录用 Bash、项目 Node 26.15.1 和已有仓库依赖执行。构建阶段只获取公开源码、镜像与包。实验进程使用 Docker 断网容器，不挂载宿主工作区、Docker 套接字或虚拟化设备。桌面和 SDK 以 UID 1000 运行。Rust 客体守护进程在容器内切换用户、发信号和修改所有者，保留 `SETUID`、`SETGID`、`KILL` 和 `CHOWN`。不使用特权模式。

## 准备

每次首次构建使用独立目录和镜像名。已有同一提交的干净上游检出时，可直接设置 `cube` 并跳过初始化、获取和切换三行。

```bash
set -euo pipefail
probe="$PWD/docs/super-agent/07-experiments/computer"
mkdir -p .tmp/sa-audit/providers
assets="$(mktemp -d "$PWD/.tmp/sa-audit/providers/build08.XXXXXXXX")"
cube="$assets/upstream"
sha=0313a2b9c4af114e8f3492b0d87ef76618145883
git init -q "$cube"
git -C "$cube" fetch --depth=1 https://github.com/TencentCloud/CubeSandbox.git "$sha"
git -C "$cube" checkout -q --detach FETCH_HEAD
test "$(git -C "$cube" rev-parse HEAD)" = "$sha"
mkdir "$assets/computer" "$assets/src"
cp "$probe"/package*.json "$assets/computer/"
npm ci --prefix "$assets/computer" --ignore-scripts --no-audit --no-fund
git -C "$cube" archive "$sha" CubeAPI/src CubeAPI/Cargo.toml CubeAPI/Cargo.lock \
  CubeAPI/build.rs openapi.yml CubeProxy/lua CubeProxy/tests CubeEgress/lua \
  CubeEgress/tests cube-envd | tar -xf - -C "$assets/src"
docker build -f "$probe/api.Dockerfile" --output "type=local,dest=$assets/compiled-api" "$assets/src"
docker build -f "$probe/envd.Dockerfile" --output "type=local,dest=$assets/compiled" "$assets/src/cube-envd"
docker build -f "$probe/policy.Dockerfile" --output "type=local,dest=$assets/compiled-policy" "$assets/src"
image="sa-exp08:$(basename "$assets" | tr '[:upper:]' '[:lower:]')"
docker build -t "$image" infra/sandboxes/computer
```

[CubeAPI 构建](api.Dockerfile)和[客体构建](envd.Dockerfile)用各自的 Cargo 锁文件和固定 Rust 基础镜像。依赖下载后断网编译。[策略测试](policy.Dockerfile)使用 LuaJIT，运行五份上游脚本。桌面镜像中的 Debian 软件包随软件源更新，比较结果时记录本次镜像 ID。

## 执行与回收

```bash
bash "$probe/replay.sh" "$assets" "$image"
docker ps -a --filter "ancestor=$image" --format '{{.ID}}'
docker image rm "$image"
```

[复跑脚本](replay.sh)逐项执行 SDK 协议、真实 API、客体、附件、屏幕和仓库回归。各容器以 `--rm` 或仓库测试的 `finally` 清理。检查容器列表为空后，只移除本次创建的镜像。[本次回收记录](evidence/cleanup.txt)包含核对过的镜像摘要和结果。编译产物和记录保留在 `$assets`。再次运行时复用构建产物，若删了镜像则重新构建。

## 如何判读

输出目录名以 `exp08.` 开头。[原始记录](evidence/)提供可对照的输入和结果。[无 KILL 对照](evidence/no-kill.json)会出现 `killDenied=500`，随后发送 `exit` 清理进程。[有 KILL 对照](evidence/envd.json)应能终止进程。两组均检查已断开的旧句柄在进程存活时能否继续输入。`newPath.status=403` 和 `sdkCreated=false` 分别记录原始上传及 SDK 新建失败。`unshareControl=EPERM` 是独立进程在同一容器中测得的结果。脚本通过表示成功检出了该限制或已逐字验证新文件。`screens.json` 的标题应为 `readya` 和 `readyab`。`delivery.json` 的摘要应对应客体生成的 19 字节 CSV。真正的微虚拟机、默认 Go envd、第三方网络和用户三端未包含在该脚本中。

旧镜像和首次断网构建均不可用。重建只在下载依赖时联网。首次离线测试把 `COPY_TEST_DATABASE=0` 解释成开启，准备阶段因无数据库 URL 退出。去掉变量后，放在仓库内的临时脚本又继承了 ES 模块语义。脚本现已取消数据库变量，并只在临时目录声明 CommonJS。没有连接或启动 PostgreSQL。
