import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './app/**/*.{ts,tsx}',
    './components/**/*.{ts,tsx}',
    './lib/**/*.{ts,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        cream: {
          50:  '#FDFCF8',
          100: '#FAF9F5',
          200: '#F5F2EA',
          300: '#EDE9DF',
          400: '#E5E0D5',
          500: '#D6CFBF',
        },
        claude: {
          50:  '#FDF6F2',
          100: '#FBE7DC',
          200: '#F5C7B0',
          300: '#EEAB8C',
          400: '#E08F6E',
          500: '#CC785C',
          600: '#B5532F',
          700: '#9C4527',
          // 品牌主强调色（按钮/标签/链接/进度条全站在用 claude-orange，此前未定义→渲染无色）
          orange: '#CC785C',
        },
        ink: {
          900: '#1F1E1D',
          800: '#2A2724',
          700: '#3D3935',
          600: '#544F49',
          500: '#6B6862',
          400: '#8A857F',
          300: '#A8A39C',
          // 多个页面用了 ink-100/200（如 border-ink-100）—— 补齐缺失的浅阶
          200: '#D4CFC8',
          100: '#E8E5E0',
        },
      },
      fontFamily: {
        serif: ['"Source Serif Pro"', 'ui-serif', 'Georgia', 'Cambria', '"Times New Roman"', 'serif'],
        sans:  ['ui-sans-serif', 'system-ui', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'sans-serif'],
      },
      letterSpacing: {
        tightish: '-0.015em',
        eyebrow: '0.18em',
      },
      fontSize: {
        // 真正只在桌面端做芯片/徽章的超紧字号(11px),不抬升 mobile
        '2xs': ['0.6875rem', { lineHeight: '1.4' }],
        // 数据表格基准字号 —— 配合 globals.css 中的 .text-data,mobile 自动抬到 14px
        // (tabular-nums 在 .text-data CSS class 中处理,这里 fontSize 元组不接受 fontVariantNumeric)
        'data': ['0.8125rem', { lineHeight: '1.5', letterSpacing: '0' }],
      },
      boxShadow: {
        soft: '0 1px 2px rgba(60, 50, 40, 0.04), 0 0 0 1px rgba(60, 50, 40, 0.04)',
        // 暖色调阴影 —— 用墨/赭石而非纯灰,贴合 cream 主调,像"印刷品"
        lift: '0 1px 2px rgba(60, 50, 40, 0.05), 0 8px 24px -8px rgba(60, 50, 40, 0.12)',
        card: '0 1px 0 rgba(60, 50, 40, 0.05), 0 12px 32px -12px rgba(60, 50, 40, 0.10)',
        // focus 用,比浏览器默认蓝框考究
        ringClaude: '0 0 0 3px rgba(204, 120, 92, 0.18)',
        ringInk: '0 0 0 3px rgba(31, 30, 29, 0.10)',
      },
      backgroundImage: {
        // 顶部一抹暖光,挂在落地页 / auth 页 body 上即得
        'top-glow': 'radial-gradient(ellipse 60% 40% at 50% 0%, rgba(204,120,92,0.08), transparent 70%)',
        // 极淡纸面纹理(可叠在 cream 背景上增加密度)
        'paper': 'radial-gradient(circle at 25% 15%, rgba(204,120,92,0.04), transparent 50%), radial-gradient(circle at 80% 85%, rgba(31,30,29,0.03), transparent 55%)',
      },
      keyframes: {
        fadeUp: {
          '0%': { opacity: '0', transform: 'translateY(8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
        // 余额变化时的一次性"闪一下"动画 —— 颜色从品牌橙短暂提亮 + 轻微 scale 跳一下
        balanceFlash: {
          '0%':   { transform: 'scale(1)',    color: 'var(--brand-color)' },
          '30%':  { transform: 'scale(1.08)', color: '#EA580C' },
          '60%':  { transform: 'scale(1.02)', color: '#EA580C' },
          '100%': { transform: 'scale(1)',    color: 'var(--brand-color)' },
        },
      },
      animation: {
        'fade-up': 'fadeUp 520ms ease both',
        'shimmer': 'shimmer 1.6s linear infinite',
        'balance-flash': 'balanceFlash 400ms ease-out',
      },
    },
  },
  plugins: [],
};

export default config;
