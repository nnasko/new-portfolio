import type { Config } from "tailwindcss";
import plugin from 'tailwindcss/plugin';

const scrollbarHidePlugin = plugin(({ addUtilities }) => {
  addUtilities({
    '.scrollbar-hide': {
      /* IE and Edge */
      '-ms-overflow-style': 'none',
      /* Firefox */
      'scrollbar-width': 'none',
      /* Safari and Chrome */
      '&::-webkit-scrollbar': {
        display: 'none'
      }
    }
  });
});

const config: Config = {
  darkMode: "class",
  content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ["var(--font-space-grotesk)"],
      },
      // The black sheet that rises over a 3D page when the visitor leaves it (app/world/leave.tsx).
      // Same timing curve as the loading screen's lift, so the two read as one movement.
      keyframes: {
        cover: {
          from: { transform: "translateY(100%)", borderRadius: "3rem 3rem 0 0" },
          to: { transform: "translateY(0)", borderRadius: "0" },
        },
      },
      animation: {
        cover: "cover 650ms cubic-bezier(0.76, 0, 0.24, 1) both",
      },
      colors: {
        brand: {
          green: "#047857",
          "green-light": "#059669",
          "green-dark": "#065f46",
          "green-muted": "rgba(4, 120, 87, 0.15)",
        },
      },
    },
  },
  plugins: [scrollbarHidePlugin],
};

export default config;
