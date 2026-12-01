import { defineConfig } from 'vitepress';

const GITHUB_URL = 'https://github.com/LiWithDream/agy-studio';
const RELEASES_URL = 'https://github.com/LiWithDream/agy-studio/releases';

export default defineConfig({
  base: '/agy-studio/',
  cleanUrls: true,
  appearance: 'dark',
  lastUpdated: true,

  head: [
    ['link', { rel: 'icon', type: 'image/png', href: '/agy-studio/images/icons/hero-emblem.png' }],
    ['meta', { name: 'theme-color', content: '#111110' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: 'AGY Studio' }],
    ['meta', { property: 'og:image', content: 'https://liwithdream.github.io/agy-studio/images/icons/hero-emblem.png' }],
  ],

  locales: {
    root: {
      label: 'English',
      lang: 'en-US',
      title: 'AGY Studio',
      description: 'Give Google Antigravity a transparent cockpit and a deterministic engineering control plane.',
      themeConfig: {
        nav: [
          { text: 'Getting Started', link: '/guide/getting-started', activeMatch: '/guide/getting-started' },
          { text: 'Cockpit', link: '/guide/everyday-cockpit', activeMatch: '/guide/everyday-cockpit' },
          { text: 'Control Plane', link: '/guide/control-plane', activeMatch: '/guide/control-plane' },
          { text: 'Governance', link: '/guide/project-governance', activeMatch: '/guide/project-governance' },
          {
            text: 'Reference',
            activeMatch: '/reference/',
            items: [
              { text: 'Architecture & Safety', link: '/reference/architecture-and-safety' },
              { text: 'Maintenance & Troubleshooting', link: '/reference/maintenance-and-troubleshooting' },
              { text: 'CLI & Shortcuts', link: '/reference/cli-and-shortcuts' },
            ],
          },
          { text: 'Releases', link: RELEASES_URL },
        ],
        sidebar: [
          {
            text: 'Getting Started',
            items: [
              { text: 'Install, Pause & Uninstall', link: '/guide/getting-started' },
              { text: 'Everyday Cockpit', link: '/guide/everyday-cockpit' },
            ],
          },
          {
            text: 'Engineering Control Plane',
            items: [
              { text: 'Inbox, Receipts, Race & Autonomy', link: '/guide/control-plane' },
              { text: 'Worktrees & Adaptive Governance', link: '/guide/project-governance' },
            ],
          },
          {
            text: 'Operations & Reference',
            items: [
              { text: 'Architecture & Safety Boundaries', link: '/reference/architecture-and-safety' },
              { text: 'Maintenance & Troubleshooting', link: '/reference/maintenance-and-troubleshooting' },
              { text: 'CLI Commands & Shortcuts', link: '/reference/cli-and-shortcuts' },
            ],
          },
        ],
        outline: { level: [2, 3], label: 'On this page' },
        docFooter: { prev: 'Previous', next: 'Next' },
        footer: {
          message: 'Independent community open-source project (not affiliated with Google) · MIT License',
          copyright: 'AGY Studio (formerly MAGA)',
        },
        editLink: {
          pattern: 'https://github.com/LiWithDream/agy-studio/edit/main/docs-site/:path',
          text: 'Edit this page on GitHub',
        },
      },
    },
    zh: {
      label: '简体中文',
      lang: 'zh-CN',
      link: '/zh/',
      title: 'AGY Studio',
      description: '给 Google Antigravity 装上透明仪表盘与确定性工程控制面。',
      themeConfig: {
        nav: [
          { text: '快速开始', link: '/zh/guide/getting-started', activeMatch: '/zh/guide/getting-started' },
          { text: '日常驾驶舱', link: '/zh/guide/everyday-cockpit', activeMatch: '/zh/guide/everyday-cockpit' },
          { text: '工程控制面', link: '/zh/guide/control-plane', activeMatch: '/zh/guide/control-plane' },
          { text: '项目治理', link: '/zh/guide/project-governance', activeMatch: '/zh/guide/project-governance' },
          {
            text: '参考与运维',
            activeMatch: '/zh/reference/',
            items: [
              { text: '架构与安全边界', link: '/zh/reference/architecture-and-safety' },
              { text: '维护手册与排障', link: '/zh/reference/maintenance-and-troubleshooting' },
              { text: 'CLI 命令与快捷键', link: '/zh/reference/cli-and-shortcuts' },
            ],
          },
          { text: '版本发布', link: RELEASES_URL },
        ],
        sidebar: [
          {
            text: '快速上手',
            items: [
              { text: '安装、暂停与卸载', link: '/zh/guide/getting-started' },
              { text: '日常透明驾驶舱', link: '/zh/guide/everyday-cockpit' },
            ],
          },
          {
            text: '工程控制面',
            items: [
              { text: '收件箱、回执、赛马与自治', link: '/zh/guide/control-plane' },
              { text: 'Worktree 与自适应项目治理', link: '/zh/guide/project-governance' },
            ],
          },
          {
            text: '运维与参考',
            items: [
              { text: '架构设计与安全边界', link: '/zh/reference/architecture-and-safety' },
              { text: '长期维护与故障排查', link: '/zh/reference/maintenance-and-troubleshooting' },
              { text: 'CLI 命令与快捷键速查', link: '/zh/reference/cli-and-shortcuts' },
            ],
          },
        ],
        outline: { level: [2, 3], label: '本页目录' },
        docFooter: { prev: '上一页', next: '下一页' },
        darkModeSwitchLabel: '外观切换',
        lightModeSwitchTitle: '切换浅色模式',
        darkModeSwitchTitle: '切换深色模式',
        sidebarMenuLabel: '菜单',
        returnToTopLabel: '回到顶部',
        langMenuLabel: '语言切换',
        lastUpdatedText: '最后更新',
        footer: {
          message: '社区独立开源项目（非 Google 官方产品）· MIT 开源协议',
          copyright: 'AGY Studio（早期曾用名 MAGA）',
        },
        editLink: {
          pattern: 'https://github.com/LiWithDream/agy-studio/edit/main/docs-site/:path',
          text: '在 GitHub 上编辑此页',
        },
      },
    },
  },

  themeConfig: {
    logo: '/images/icons/hero-emblem.png',
    siteTitle: 'AGY Studio',
    socialLinks: [{ icon: 'github', link: GITHUB_URL }],
    search: {
      provider: 'local',
      options: {
        locales: {
          zh: {
            translations: {
              button: { buttonText: '搜索文档', buttonAriaLabel: '搜索文档' },
              modal: {
                noResultsText: '未找到相关内容',
                resetButtonTitle: '清除查询条件',
                footer: { selectText: '选择', navigateText: '切换', closeText: '关闭' },
              },
            },
          },
        },
      },
    },
  },
});
