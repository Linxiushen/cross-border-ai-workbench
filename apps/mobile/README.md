# Neptune.AI Mobile (Expo)

Expo SDK 54 + React Native + Expo Router 移动端，复用 `@neptune-ai/sdk` 与后端通信。

## 开发

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm --filter @neptune-ai/sdk build
pnpm --filter @neptune-ai/mobile exec expo install --check
cd apps/mobile
EXPO_PUBLIC_API_URL=http://你的局域网IP:3001 pnpm start
```

需要 Node.js >= 20.19.4 和 pnpm 9.12。PowerShell 中先运行 `$env:EXPO_PUBLIC_API_URL = 'http://你的局域网IP:3001'`，再运行 `pnpm start`。手机访问 `localhost:3001` 不通，必须使用开发机的 LAN IP，并确保 API 对该网络可达。Expo Go 必须支持 SDK 54；不支持时使用开发构建。原生设备上的登录、上传和流式对话仍需实际测试。

`@neptune-ai/sdk` 的入口指向构建后的 `dist/`，因此首次启动和 SDK 源码改动后都要重新构建 SDK。

## 结构

```
apps/mobile/
├── app/
│   ├── _layout.tsx          根 Stack 配置
│   ├── index.tsx            根据 token 跳 login 或 tabs
│   ├── (auth)/login.tsx
│   ├── (auth)/register.tsx
│   └── (tabs)/
│       ├── _layout.tsx      底部 Tab 配置（chat/dashboard/settings）
│       ├── chat.tsx         主对话页（流式 SDK chat）
│       ├── dashboard.tsx    KPI 卡片
│       └── settings.tsx     账户 + 跳 Web 完整设置
└── lib/client.ts            SDK + SecureStore token 持久化
```

## 关键设计

1. **SDK 全复用**：直接 `import { NeptuneClient } from '@neptune-ai/sdk'`。流式 `chat()` 是 async generator，移动端体验一致。
2. **Token 用 SecureStore**：iOS Keychain / Android EncryptedSharedPreferences，符合最佳实践。
3. **复杂设置回 Web**：付费、品牌定制、审计日志等低频操作直接打开 Web（`Linking.openURL`），不重复实现。
4. **离线 Stub**：dashboard 拿不到 analytics 时只显示 balance（SDK 自带 refresh token，离线后再上线无感）。

## 打包

先配置 EAS CLI、项目及签名信息；本仓库没有预设 `eas.json`。当前 `app.json` 不引用不存在的图标文件，正式发布前应添加自己的应用图标与 Android adaptive icon。

```bash
# iOS（需要 macOS + Xcode + Apple Developer 账号）
eas build -p ios

# Android
eas build -p android

# 或者 dev build 给内部测试
eas build --profile development
```

## 已实现 vs TODO

| | 已实现 | TODO |
|---|---|---|
| Auth | ✓ | 加 SSO |
| Chat | ✓ 流式 | 工具卡片可视化（Web 已有的 `<PlanDAG>` 等需要 React Native 重写） |
| Image upload | ✓ Expo ImagePicker | 真机权限与上传回归测试 |
| Push 通知 | - | 实现时安装与 SDK 54 匹配的 expo-notifications 并配置原生插件 |
| 离线 | 部分（token 持久化） | 离线队列 + Memory 本地缓存 |
| 多语言 | - | i18next + locale 同步 web |
| Deep link | scheme=neptune | 跳到具体对话 / Job |

整个移动端约 600 行代码，复用 SDK 后端 0 改动。
