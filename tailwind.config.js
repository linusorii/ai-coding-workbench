/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: ["class"],
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        /* shadcn tokens (mapped to design CSS variables) */
        border: "var(--border)",
        input: "var(--border-strong)",
        ring: "var(--accent)",
        background: "var(--bg)",
        foreground: "var(--text-1)",
        /* 主操作 = 墨色（openfilm 体系：浅色近黑 / 深色近白） */
        primary: {
          DEFAULT: "var(--primary)",
          foreground: "var(--on-primary)",
        },
        "primary-hover": "var(--primary-hover)",
        "on-primary": "var(--on-primary)",
        secondary: {
          DEFAULT: "var(--surface-2)",
          foreground: "var(--text-1)",
        },
        destructive: {
          DEFAULT: "var(--danger)",
          foreground: "var(--on-danger)",
        },
        "on-danger": "var(--on-danger)",
        "on-accent": "var(--on-accent)",
        muted: {
          DEFAULT: "var(--surface-2)",
          foreground: "var(--text-2)",
        },
        accent: {
          DEFAULT: "var(--accent-soft)",
          foreground: "var(--accent)",
        },
        popover: {
          DEFAULT: "var(--surface)",
          foreground: "var(--text-1)",
        },
        card: {
          DEFAULT: "var(--surface)",
          foreground: "var(--text-1)",
        },
        /* PromptDesk · openfilm 语义令牌 */
        canvas: "var(--bg)",
        panel: "var(--surface-panel)",
        selected: "var(--bg-selected)",
        hover: "var(--bg-hover)",
        pressed: "var(--bg-pressed)",
        field: "var(--surface-2)",
        surface: {
          DEFAULT: "var(--surface)",
          2: "var(--surface-2)",
          3: "var(--surface-3)",
        },
        line: {
          DEFAULT: "var(--border)",
          strong: "var(--border-strong)",
          soft: "var(--border-soft)",
        },
        ink: {
          DEFAULT: "var(--text-1)",
          1: "var(--text-1)",
          2: "var(--text-2)",
          3: "var(--text-3)",
        },
        brand: {
          DEFAULT: "var(--accent)",
          strong: "var(--accent-strong)",
          dark: "var(--accent-strong)",
          soft: "var(--accent-soft)",
          bg: "var(--accent-soft)",
          2: "var(--accent-2)",
          on: "var(--on-accent)",
        },
        success: "var(--success)",
        "success-soft": "var(--success-soft)",
        warning: "var(--warning)",
        "warning-soft": "var(--warning-soft)",
        danger: "var(--danger)",
        "danger-soft": "var(--danger-soft)",
        info: "var(--info)",
        "info-soft": "var(--info-soft)",
        chart: {
          1: "var(--chart-1)",
          2: "var(--chart-2)",
          3: "var(--chart-3)",
          4: "var(--chart-4)",
          5: "var(--chart-5)",
          6: "var(--chart-6)",
        },
      },
      fontFamily: {
        sans: [
          "Inter",
          "ui-sans-serif",
          "system-ui",
          "-apple-system",
          "Segoe UI",
          "PingFang SC",
          "Hiragino Sans GB",
          "Microsoft YaHei",
          "sans-serif",
        ],
        mono: ["'JetBrains Mono'", "ui-monospace", "SFMono-Regular", "Consolas", "monospace"],
      },
      borderRadius: {
        "2xl": "14px",
        xl: "12px",
        lg: "9px",
        md: "7px",
        sm: "4px",
        pill: "999px",
      },
      boxShadow: {
        card: "var(--shadow-card)",
        pop: "var(--shadow-pop)",
        glow: "0 0 24px rgba(129,140,248,.22)",
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
        "caret-blink": {
          "0%,70%,100%": { opacity: "1" },
          "20%,50%": { opacity: "0" },
        },
        "live-pulse": {
          "0%": { transform: "scale(1)", opacity: "0.7" },
          "70%": { transform: "scale(1.9)", opacity: "0" },
          "100%": { transform: "scale(1.9)", opacity: "0" },
        },
        shimmer: {
          "0%": { backgroundPosition: "-400px 0" },
          "100%": { backgroundPosition: "400px 0" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
        "caret-blink": "caret-blink 1.25s ease-out infinite",
        "live-pulse": "live-pulse 2s ease-out infinite",
        shimmer: "shimmer 1.6s linear infinite",
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
}
