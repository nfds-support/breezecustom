import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          clearMocks: false,
          include: ['src/**/*.test.ts'],
          exclude: ['src/web/**'],
        },
      },
      {
        test: {
          name: 'web',
          clearMocks: false,
          environment: 'happy-dom',
          include: ['src/web/**/*.test.ts'],
        },
      },
    ],
  },
});
