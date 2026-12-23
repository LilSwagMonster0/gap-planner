/**
 * Token mapping layer. Values live as CSS custom properties in
 * app/globals.css (single CSS source of truth); the JS mirror for
 * maplibre paints is lib/types.ts. Solid colors use channel-triplet
 * vars so `/NN` alpha modifiers keep working (e.g. bg-bg-raised/60,
 * text-accent-cyan/40). `line` colors keep baked-alpha literals because
 * existing code applies modifiers to them (border-line/60 etc.).
 *
 * NOTE: plain .js on purpose — the dev server hot-reloads a CJS config
 * reliably, TS configs were being cached. Do not re-add tailwind.config.ts.
 *
 * @type {import('tailwindcss').Config}
 */
module.exports = {
  darkMode: "class",
  content: [
    "./app/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./lib/**/*.{ts,tsx}",
  ],
  theme: {
    container: {
      center: true,
      padding: "1rem",
      screens: { "2xl": "1400px" },
    },
    extend: {
      colors: {
        bg: {
          base: "rgb(var(--bg-0) / <alpha-value>)",
          raised: "rgb(var(--bg-1) / <alpha-value>)",
          panel: "rgb(var(--bg-2) / <alpha-value>)",
          hover: "rgb(var(--bg-3) / <alpha-value>)",
        },
        line: {
          DEFAULT: "rgba(180 220 255 / 0.08)",
          strong: "rgba(180 220 255 / 0.16)",
          focus: "rgba(180 220 255 / 0.30)",
        },
        text: {
          DEFAULT: "rgb(var(--ink-1) / <alpha-value>)",
          muted: "rgb(var(--ink-2) / <alpha-value>)",
          dim: "rgb(var(--ink-3) / <alpha-value>)",
        },
        accent: {
          // cyan = interaction/selection ONLY (buttons, active tabs, focus)
          cyan: "rgb(var(--cyan) / <alpha-value>)",
          mint: "rgb(var(--mint) / <alpha-value>)",
          green: "rgb(var(--mint) / <alpha-value>)", // legacy alias of mint
          violet: "rgb(var(--violet) / <alpha-value>)",
          amber: "rgb(var(--amber) / <alpha-value>)",
          red: "rgb(var(--red) / <alpha-value>)",
          ice: "rgb(var(--ice) / <alpha-value>)",
        },
        // Status colors for pins — disjoint from interaction cyan + mode lines
        status: {
          planned: "rgb(var(--ice) / <alpha-value>)",
          tentative: "rgb(var(--ink-2) / <alpha-value>)",
          booked: "rgb(var(--mint) / <alpha-value>)",
          dropped: "rgb(var(--ink-3) / <alpha-value>)",
        },
        // Transit-mode colors for lines/chips — JS mirror: MODE_COLOR in lib/types.ts
        mode: {
          flight: "rgb(var(--mode-flight) / <alpha-value>)",
          bus: "rgb(var(--mode-bus) / <alpha-value>)",
          train: "rgb(var(--mode-train) / <alpha-value>)",
          hitchhike: "rgb(var(--mode-hitchhike) / <alpha-value>)",
          ferry: "rgb(var(--mode-ferry) / <alpha-value>)",
          drive: "rgb(var(--mode-drive) / <alpha-value>)",
          walk: "rgb(var(--mode-walk) / <alpha-value>)",
        },
      },
      // One radius per surface class; rounded-xl aliases to lg so the
      // outliers converge without touching every file.
      borderRadius: {
        sm: "var(--r-sm)",
        DEFAULT: "var(--r-sm)",
        md: "var(--r-md)",
        lg: "var(--r-lg)",
        xl: "var(--r-lg)",
      },
      // shadow-2xl is remapped so existing floats read correctly on the
      // near-black bg without editing each call site.
      boxShadow: {
        1: "var(--shadow-1)",
        2: "var(--shadow-2)",
        3: "var(--shadow-3)",
        "2xl": "var(--shadow-3)",
        "glow-cyan": "var(--glow-cyan)",
        "glow-mint": "var(--glow-mint)",
        "glow-ice": "var(--glow-ice)",
      },
      transitionTimingFunction: {
        out: "var(--ease-out)",
        "in-out": "var(--ease-in-out)",
      },
      transitionDuration: {
        fast: "var(--t-fast)",
        med: "var(--t-med)",
        slow: "var(--t-slow)",
      },
      fontFamily: {
        sans: ["var(--font-sans)", "'Space Grotesk'", "ui-sans-serif", "system-ui"],
        mono: ["var(--font-mono)", "'JetBrains Mono'", "ui-monospace", "monospace"],
      },
      keyframes: {
        in: {
          from: { opacity: "0", transform: "translateY(4px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        pulseSoft: { "0%,100%": { opacity: "0.6" }, "50%": { opacity: "1" } },
        overlayIn: { from: { opacity: "0" }, to: { opacity: "1" } },
        overlayOut: { from: { opacity: "1" }, to: { opacity: "0" } },
        // Centered-dialog pair: the -50% translate is baked in, so these
        // are ONLY for surfaces centered via left-1/2 top-1/2.
        dialogIn: {
          from: { opacity: "0", transform: "translate(-50%, calc(-50% + 8px)) scale(0.96)" },
          to: { opacity: "1", transform: "translate(-50%, -50%) scale(1)" },
        },
        dialogOut: {
          from: { opacity: "1", transform: "translate(-50%, -50%) scale(1)" },
          to: { opacity: "0", transform: "translate(-50%, calc(-50% + 6px)) scale(0.97)" },
        },
        // Generic pop pair for popovers/dropdowns (no translate baked in).
        popIn: {
          from: { opacity: "0", transform: "scale(0.97) translateY(4px)" },
          to: { opacity: "1", transform: "none" },
        },
        popOut: {
          from: { opacity: "1", transform: "none" },
          to: { opacity: "0", transform: "scale(0.97) translateY(4px)" },
        },
      },
      animation: {
        in: "in 220ms var(--ease-out)",
        pulseSoft: "pulseSoft 2s ease-in-out infinite",
        "overlay-in": "overlayIn 180ms var(--ease-out) both",
        "overlay-out": "overlayOut 140ms var(--ease-out) both",
        "dialog-in": "dialogIn 220ms var(--ease-out) both",
        "dialog-out": "dialogOut 150ms var(--ease-out) both",
        "pop-in": "popIn 140ms var(--ease-out) both",
        "pop-out": "popOut 120ms var(--ease-out) both",
      },
    },
  },
  plugins: [],
};
