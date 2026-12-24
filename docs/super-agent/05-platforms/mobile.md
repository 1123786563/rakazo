# Mobile

Expo 使用 `apps/mobile/app/_layout.tsx` 和原生 screen。导航、header item、Button、Menu、Alert、Picker、Switch、键盘和权限采用原生控件。移动端收到无内容 signal 后在前台和重连时重新授权读取 projection。无法显示桌面高级内容时提供安全降级和明确状态。
