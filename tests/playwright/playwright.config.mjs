// Needs a build in build/web and your own disc image: FSA_ISO=/path/to/disc.iso npm test
import { defineConfig } from '@playwright/test';

const port = Number(process.env.FSA_PORT || 8850);
export default defineConfig({
  testDir: '.',
  timeout: 15 * 60_000,
  workers: 1,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    channel: 'chrome',
    viewport: { width: 800, height: 600 },
    launchOptions: { args: ['--enable-unsafe-webgpu', '--mute-audio'] },
  },
  webServer: {
    command: `python3 tools/serve.py --port ${port} --phones --phones-bind 127.0.0.1 --phones-port ${port + 50} --dir build/web --iso "$FSA_ISO"`,
    cwd: '../..',
    port,
  },
});
