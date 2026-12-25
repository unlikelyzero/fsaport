// gamepad.spec.mjs alone, which needs nothing of what playwright.config.mjs starts.
// In CI: the Chromium that `npx playwright install chromium` brings on every system.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testMatch: 'gamepad.spec.mjs',
  timeout: 60_000,
  fullyParallel: true,
  workers: 4,                                           // they mostly wait
  use: { channel: process.env.CI ? undefined : 'chrome' },
});
