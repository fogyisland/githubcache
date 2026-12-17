# Admin 侧边栏分组 — 设计

**Status:** draft (待审阅)
**Author:** Claude (controller)
**Date:** 2026-09-12
**Predecessor:** M30 admin UX overhaul (`dba11..f2e7f19`)、M30.7c cache-miss ETA (shipped)

## 背景

Admin 侧边栏当前 18 项(M30 后),admin 角色全可见。视觉上已经拥挤 — admin 用户在桌面端看到 18 个 `<li>`,即使 dev:server 已经做了折叠优化,用户依然反馈:

1. 找不到入口(17 个同名级别的 `<li>` 平铺)
2. 信息重复(三角:refresh / queue / ingestion 都展示 `pending` 数)
3. 页面功能重叠(reports / queries 80% 重叠)

本 spec 只处理第 1 项 — **导航分组**。第 2 / 3 项分别由后续的 refresh+queue 合并、reports+queries 合并两个 plan 处理。

## 目标

- 把 18 项按功能归到 5 个组,每个组一个 collapse/expand 标题
- 视觉重量减半(从 18 个 `<li>` 折叠到 5 个组标题 + 当前组的 3-4 个链接)
- 0 个路由删除、0 个页面合并 — 仅侧边栏结构 + i18n 增量
- 命令面板保持向后兼容(分组是 sidebar-only)

## 5 个组

| 组 ID | 标题(英) | 标题(中) | 内容(按现有顺序) |
|---|---|---|---|
| `overview` | Overview | 概览 | `dashboard` |
| `access` | Access | 访问 | `users`, `api-keys`, `github-tokens` |
| `data` | Data | 数据 | `repositories`, `ingestion`, `providers` |
| `operations` | Operations | 运维 | `refresh`, `queue`, `webhooks`, `audit` |
| `system` | System | 系统 | `database`, `api-settings`, `insights`, `email`, `email-log`, `reports`, `queries` |

**关键决策:**
1. **角色保留在每项上,不在组上** — `roles` 仍然写在 `ADMIN_SECTIONS[i]` 上。过滤逻辑 `s.roles.includes(userRole)` 不变,这样同组内的 admin-only 项对 operator 自然隐藏(只是该组变得更短)。
2. **email + email-log 进同一组** — 之前是 2 个独立 `<li>`,合并后只占同一组里的 2 行,且 email-log 仍保留独立的 slug / href / 高亮逻辑(M28.bug-fix 已修)。视觉上是 2 行,不再跨组跳跃。
3. **reports + queries 进同一组** — 暂时只是视觉分组,不合并路由。这一步留给后续 plan。
4. **dashboard 单独成组** — 它是唯一"operator 看到的"概览,放进 `overview` 组意味着 operator 只看到 1 个组(`overview`)+ `access` 组的 2 项 + `data` 组的 1 项 = 4 项,比之前 7 项减半。

## 主要设计变更

### 1. 类型层 — 新增 `AdminGroup` + 把 `ADMIN_SECTIONS` 改成分组版

`src/app/admin/_components/admin-sidebar.tsx` 当前导出 `AdminSection[]` 数组。新增 `AdminGroupSlug` 字面量类型 + `AdminGroup` interface + 把现有数组改成 `ADMIN_GROUPS: AdminGroup[]`,每个组带 `slugs: AdminSectionSlug[]`,渲染时按 slug 找回 `AdminSection`。

```ts
export type AdminGroupSlug = 'overview' | 'access' | 'data' | 'operations' | 'system';

export interface AdminGroup {
  slug: AdminGroupSlug;
  slugs: AdminSectionSlug[];   // 顺序即渲染顺序
  roles: Array<'admin' | 'operator'>;   // M30.8: 给组也加角色,见决策 6
}

export const ADMIN_GROUPS: AdminGroup[] = [
  { slug: 'overview',   slugs: ['dashboard'],  roles: ['admin', 'operator'] },
  { slug: 'access',     slugs: ['users', 'api-keys', 'github-tokens'], roles: ['admin', 'operator'] },
  { slug: 'data',       slugs: ['repositories', 'ingestion', 'providers'], roles: ['admin', 'operator'] },
  { slug: 'operations', slugs: ['refresh', 'queue', 'webhooks', 'audit'], roles: ['admin'] },
  { slug: 'system',     slugs: ['database', 'api-settings', 'insights', 'email', 'email-log', 'reports', 'queries'], roles: ['admin'] },
];
```

`ADMIN_SECTIONS` 保留为 `Record<AdminSectionSlug, AdminSection>` 形式(从 `Array` 转 `Map`),仍被 `palette-loader.ts` 复用。但 export 名仍叫 `ADMIN_SECTIONS` 不破坏向后兼容。

**`sectionFromPath`** 不变(M30 已修好)。

### 2. 折叠状态 — 客户端 useState + localStorage 持久化

`AdminSidebar` 组件现在是 'use client' 组件(M30 改过)。折叠状态存在客户端:

```tsx
const [collapsed, setCollapsed] = useState<Record<AdminGroupSlug, boolean>>({});
useEffect(() => {
  // 启动时读 localStorage('ghc.admin.sidebar.collapsed')
  // 缺失字段默认 false (展开)
}, []);
useEffect(() => {
  // 写回 localStorage
}, [collapsed]);
```

**默认全部展开**(无 localStorage 时),首次访问的所有 5 个组都看到,不破坏 muscle memory;后续访问保留用户选择。

**当前 active section 所属组强制展开** — 即使 localStorage 标记 collapsed,只要 `sectionFromPath(pathname)` 命中的 section 在某组里,该组必须展开。这是 JSDoc 必须说明的产品行为,避免"我点了某个链接,什么都没发生"。

### 3. i18n 增量

`messages/en.json` + `messages/zh.json` 都加:

```jsonc
{
  "admin": {
    "shell": {
      "groups": {
        "overview":   { "label": "Overview" },
        "access":     { "label": "Access" },
        "data":       { "label": "Data" },
        "operations": { "label": "Operations" },
        "system":     { "label": "System" }
      },
      "groupToggle": {
        "collapse": "Collapse {group}",
        "expand":   "Expand {group}"
      }
    }
  }
}
```

中文:
```jsonc
"groups": {
  "overview":   { "label": "概览" },
  "access":     { "label": "访问" },
  "data":       { "label": "数据" },
  "operations": { "label": "运维" },
  "system":     { "label": "系统" }
},
"groupToggle": {
  "collapse": "折叠 {group}",
  "expand":   "展开 {group}"
}
```

`messages/*.json` 的 `admin.shell.sections.*` 18 项保留不动(命令面板还在用)。

### 4. CSS 增量

`src/app/globals.css` 第 2261 块侧边栏样式后追加:

```css
.ghc-admin-sidebar-group {
  list-style: none;
  margin: 0 0 0.5rem;
  padding: 0;
}
.ghc-admin-sidebar-group-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.375rem 0.75rem;
  font-size: 0.6875rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-secondary);
  background: none;
  border: none;
  width: 100%;
  text-align: left;
  cursor: pointer;
  border-radius: 6px;
}
.ghc-admin-sidebar-group-header:hover {
  background: var(--surface-sunken);
}
.ghc-admin-sidebar-group-header:focus-visible {
  outline: 2px solid var(--brand);
  outline-offset: -2px;
}
.ghc-admin-sidebar-group-items {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ghc-admin-sidebar-group[hidden] { display: none; }
@media (max-width: 1023px) {
  .ghc-admin-sidebar-group-items { flex-direction: row; }
}
```

**关于 `text-transform: uppercase`** — CLAUDE.md 的 i18n 部分没有禁止,但 design system 一贯走 sentence case。这个 `text-transform` 是给英文组标签用的视觉分组手段,中文 zh.json 里的组标签不受影响(中文字符大小写不敏感)。这是 deliberate decision,不是默认。

### 5. 命令面板(`palette-loader.ts`)— 不动

`palette-loader.ts:40` 的 `visible = ADMIN_SECTIONS.filter(...)` 改为 `visible = ADMIN_GROUPS.flatMap(g => g.slugs.map(s => ADMIN_SECTIONS[s])).filter(...)`,保持现有 `PaletteSection[]` 输出形状。命令面板继续把 18 项平铺,不分组(分组是 sidebar-only 的视觉决定)。

### 6. 角色策略

**决策:组的 `roles` 字段给组加角色。** 即 `access` 组对 operator 可见,但该组内的 `users` 项(`roles: ['admin']`)对 operator 隐藏 — 视觉结果是:operator 看到的 access 组只有 `api-keys` 和 `github-tokens` 2 项(原来是 3 项含隐藏的 users)。

如果 operator 完全看不到某组,整组折叠(用 `hidden` 属性),不渲染占位。这是产品的 deliberate 行为:operator 不应该看到 `operations` 和 `system`(都是 admin-only)。

`operations` 和 `system` 组的 `roles: ['admin']`,operator 完全看不到。

## 风险点

1. **localStorage 在 SSR 阶段不存在** — 用 `useEffect` 读,M30 已用同样的模式处理 'use client' 组件的 pathname。
2. **窗口缩窄时(< 1024px)组标题占空间** — 移动端导航是 `flex-direction: row`,组标题变得不必要。当前 spec 不改移动端布局,折叠按钮在窄屏隐藏(用 media query)。视觉是所有组平铺,各组之间用细竖线 `|` 区分(JSDoc 注明)。
3. **折叠状态跨用户冲突** — localStorage 是按浏览器,不是按用户。多个 admin 共享同一台机器时会看到同样的折叠状态。可接受(M30 已经用同样模式处理 `theme` / `lang` / `timezone` 偏好)。
4. **i18n parity test 必须 green** — `tests/unit/i18n-coverage.test.ts` 强制 en.json 和 zh.json key 完全对齐。新增 `groups.*` 和 `groupToggle.*` 必须在两个文件都加。
5. **现有测试 mock 需要扩展** — `tests/unit/admin-shell.test.tsx`、`tests/unit/admin-shell-i18n.test.tsx`、`tests/integration/admin-sidebar-highlight.test.tsx` 都 mock `useTranslations`,需要补 `groups.*` 和 `groupToggle.*` key 才能渲染 group labels。
6. **`scripts/admin-smoke.mjs` Playwright 选择器** — 当前选择器假设扁平 `<li class="ghc-admin-sidebar-item">`。分组后选择器要更新成 `.ghc-admin-sidebar-group[data-group="access"]` 之类。
7. **`palette-loader.ts` 的扁平逻辑** — 切到 `ADMIN_GROUPS` 后必须保持 visible 顺序不变(M30 文档有说明命令面板 hit 排序依赖数组顺序)。

## 不做什么(scope)

- 不合并任何页面(refresh+queue、reports+queries、email+email-log 留给后续 plan)
- 不改 `ADMIN_SECTIONS` 中任何 `href` / `slug` / `icon`(深度链接不破)
- 不改 dashboard / ingestion / database 等任何页面内容
- 不动 admin 视觉系统(M29 的 professional 主题不进 admin,CLAUDE.md + M30 已确认)
- 不动命令面板的现有 UX(分组只在 sidebar)

## 测试

- `tests/unit/admin-sidebar-groups.test.tsx` — 新建
  - 5 个组渲染正确顺序
  - 角色过滤:operator 看不到 `operations` / `system`,看到 `access` 内只 2 项
  - 折叠/展开按钮触发状态变化并写 localStorage
  - 当前 active section 所在组即使被手动折叠也强制展开
  - i18n 标签渲染正确(中英文)
- `tests/integration/admin-sidebar-highlight.test.tsx` — 更新 mock
  - `groups.*` + `groupToggle.*` label 必须存在于 mock 中(否则测试自己会塌)
- `tests/unit/i18n-coverage.test.ts` — 已经自动覆盖,新增 key 必须 en/zh 都加

## 性能

- 当前 `AdminSidebar` 一次渲染 18 个 `<li>` + 18 个 `<Link>`,分组后 5 个组头(其中 2 个对 operator 完全 `hidden`) + 最多 13 个 `<li>`(operator 7 个)。DOM 节点不增反减。
- localStorage 读取只在首次 useEffect,SSR 阶段零开销。
- 不引入新依赖。