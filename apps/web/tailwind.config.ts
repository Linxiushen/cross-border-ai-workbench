import type { Config } from 'tailwindcss';

const themeColor = (name: string) => `rgb(var(--${name}) / <alpha-value>)`;
const themeScale = (name: string, steps: number[]) => Object.fromEntries(steps.map((step) => [step, themeColor(`${name}-${step}`)]));

const config: Config = {
  content: [
    './app/**/*.{ts,tsx}',
    './components/**/*.{ts,tsx}',
    './lib/**/*.{ts,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        cream: themeScale('cream', [50, 100, 200, 300, 400, 500]),
        claude: {
          // Compatibility aliases for the soft-material workstation palette.
          ...themeScale('claude', [50, 100, 200, 300, 400, 500, 600, 700]),
          orange: themeColor('action'),
        },
        ink: themeScale('ink', [100, 200, 300, 400, 500, 600, 700, 800, 900]),
        pastel: Object.fromEntries(['lavender', 'butter', 'mint', 'peach'].map((name) => [name, themeColor(`pastel-${name}`)])),
        scrim: themeColor('scrim'),
      },
      // Background and foreground are deliberately independent: a primary
      // button stays legible when ink text becomes light in a dark appearance.
      backgroundColor: {
        white: themeColor('bg-elev'),
        ink: { 900: themeColor('action'), 800: themeColor('action-hover') },
        claude: { 600: themeColor('action-hover'), 700: themeColor('action') },
        ...Object.fromEntries(['red', 'rose', 'amber', 'yellow', 'emerald', 'green', 'blue', 'sky', 'violet', 'purple'].map((name) => [name, { 50: themeColor(`${name}-soft`), 100: themeColor(`${name}-soft`) }])),
      },
      textColor: {
        ...Object.fromEntries(['red', 'rose', 'amber', 'yellow', 'emerald', 'green', 'blue', 'sky', 'violet', 'purple'].map((name) => [name, { 600: themeColor(`${name}-text`), 700: themeColor(`${name}-text`), 800: themeColor(`${name}-text`), 900: themeColor(`${name}-text`) }])),
      },
      borderColor: {
        white: themeColor('edge'),
        ink: { 900: themeColor('action'), 800: themeColor('action-hover') },
        ...Object.fromEntries(['red', 'rose', 'amber', 'yellow', 'emerald', 'green', 'blue', 'sky', 'violet', 'purple'].map((name) => [name, { 100: themeColor(`${name}-line`), 200: themeColor(`${name}-line`) }])),
      },
      fontFamily: {
        // `font-serif` is widely used by the existing app for headings. Map it
        // to the Studio UI stack so legacy pages inherit the new product voice.
        serif: ['"Segoe UI Variable Text"', '"Segoe UI"', '"PingFang SC"', '"Microsoft YaHei"', 'sans-serif'],
        sans:  ['"Segoe UI Variable Text"', '"Segoe UI"', '"PingFang SC"', '"Microsoft YaHei"', 'sans-serif'],
      },
      letterSpacing: {
        tightish: '-0.025em',
        eyebrow: '0.08em',
      },
      fontSize: {
        // 真正只在桌面端做芯片/徽章的超紧字号(11px),不抬升 mobile
        '2xs': ['0.6875rem', { lineHeight: '1.4' }],
        // 数据表格基准字号 —— 配合 globals.css 中的 .text-data,mobile 自动抬到 14px
        // (tabular-nums 在 .text-data CSS class 中处理,这里 fontSize 元组不接受 fontVariantNumeric)
        'data': ['0.8125rem', { lineHeight: '1.5', letterSpacing: '0' }],
      },
      borderRadius: {
        md: '0.75rem',
        lg: '1rem',
        xl: '1.25rem',
        '2xl': '1.5rem',
        '3xl': '1.875rem',
      },
      boxShadow: {
        soft: 'var(--shadow-soft)',
        lift: 'var(--shadow-lift)',
        card: 'var(--shadow-card)',
        inset: 'var(--shadow-inset)',
        ringClaude: '0 0 0 3px rgb(var(--accent) / 0.28)',
        ringInk: '0 0 0 3px rgb(var(--fg) / 0.16)',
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
          '30%':  { transform: 'scale(1.04)', color: '#8A76AE' },
          '60%':  { transform: 'scale(1.01)', color: '#8A76AE' },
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
