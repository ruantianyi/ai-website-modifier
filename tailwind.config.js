/** ReStyle AI — Tailwind for extension pages (popup/options), NOT content scripts. */
export default {
  content: ['./src/**/*.{ts,tsx,html,css}', '!./src/content/**'],
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#f5f0fd',
          100: '#ede4fb',
          500: '#7c3ed6',
          600: '#6a2fc2',
          700: '#5a28a3',
        },
      },
    },
  },
  plugins: [],
};
