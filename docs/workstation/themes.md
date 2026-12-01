# 工作空间主题

从工作台顶栏的外观入口，或「设置 → 外观与主题」进入 `/settings/appearance`。点击主题卡立即应用，无需保存；桌面与手机共用同一套偏好。

| ID | 名称 | 明暗 | 适用观感 |
| --- | --- | --- | --- |
| `studio` | 柔雾工作室 | 浅色 | 原有柔和材质、浅紫与中性色层次 |
| `paper` | 暖纸 | 浅色 | 暖白纸感、棕墨文字，适合阅读与创作 |
| `graphite` | 石墨 | 深色 | 中性深灰、低亮度表面与清晰文字 |
| `ocean` | 深海 | 深色 | 海蓝表面、柔亮青色强调 |

「跟随系统」是独立偏好 `system`，在系统浅色模式使用 `studio`，深色模式使用 `graphite`；系统明暗变化时自动更新。显式选择四套主题后，不再受系统明暗变化影响。

## 存储与迁移

偏好保存在当前来源的浏览器 `localStorage`，键为 `neptune:theme`。它不是账户设置，不会通过后端同步到其他设备或浏览器；同一来源的浏览器标签页通过 `storage` 事件同步。

旧值 `light` 迁移为 `studio`，旧值 `dark` 迁移为 `graphite`；`system` 保留，缺失或不支持的值回到 `system`。浏览器限制存储时仍可在当前页面切换，但刷新后的持久化不保证可用。

## 实现位置

- `apps/web/lib/themes.ts`：主题目录、类型、旧值解析、系统映射，以及首屏初始化脚本。
- `apps/web/components/appearance-provider.tsx`：根级共享状态、存储、跨标签同步与系统明暗监听。
- `apps/web/hooks/use-theme.ts`：`useTheme()` 返回 `mode`、`setMode`、`resolvedTheme`、`ready`。
- `apps/web/app/layout.tsx`：首屏脚本与 `AppearanceProvider`。`data-appearance` 表示四套主题，`data-theme` 与 `color-scheme` 表示明暗。
- `apps/web/app/themes.css`：四套语义色、表面、文字、强调、状态色、阴影与画布环境变量；由 `globals.css` 引入。
- `apps/web/tailwind.config.ts`：将现有 Tailwind 色名映射到主题变量，支持透明度修饰。
- `apps/web/components/theme-picker.tsx`、`theme-toggle.tsx`：主题选择与持久入口；外观页位于 `apps/web/app/(app)/settings/appearance/page.tsx`。

## 新组件用色约定

工作台 UI 复用 `cream-*` 表面、`ink-*` 文字、`claude-*` 强调与 `pastel-*` 柔和色等兼容语义类，优先使用共享 `Card`、`Button`、`Input` 等基础组件。`bg-white` 代表当前主题的抬升表面，`border-white` 代表主题边缘；不要把这些兼容类当成固定白色像素。

按钮背景与文字层级独立：`bg-ink-900` / `bg-claude-orange` 使用 `--action`，悬停使用 `--action-hover`，不会因深色主题的 `text-ink-900` 变亮而把按钮也反转成浅色。`text-white` 保持白色，用于这些实色操作按钮或媒体叠字；遮罩使用 `bg-scrim/*`。

固定内容颜色要显式保留 literal 值。例如真实画布中的白纸、Amazon 商品预览的白色页面、产品图片和媒体像素不能随着 UI 主题染色，可使用 `bg-[#ffffff]` 等固定值。画布外部网格和工作环境可以使用 `--canvas-bg`、`--canvas-grid` 等主题变量。主题卡自身的四色预览也固定取自主题目录，使四套风格始终可以并排比较。

GenScape 等通过 iframe 打开的独立应用保留自己的主题机制，父工作台不会跨 iframe 注入样式或自动修改其外观。团队 Logo 与品牌色仍由「品牌定制」管理，与当前浏览器的工作空间主题分开。
