// Needs a build in build/web and your own disc image: FSA_ISO=/path/to/disc.iso npm test
// FSA_DIR: another build than build/web. WATCH=1: a visible window with sound, at normal speed.
import { defineConfig } from '@playwright/test';

const watch = !!process.env.WATCH;
const port = Number(process.env.FSA_PORT || 8850);
// The shell fills it in, and Windows' writes it another way.
const iso = !process.env.FSA_ISO ? '' : process.platform === 'win32' ? '--iso "%FSA_ISO%"' : '--iso "$FSA_ISO"';
export default defineConfig({
  testDir: '.',
  timeout: (watch ? 60 : 15) * 60_000,
  workers: 1,
  // The playthrough twice over the same driver: `fast` wins every stage with a test
  // hook, `legit` plays with the pad alone. `phone` is a controller and three phones
  // in one game. `parts` is everything else.
  projects: [
    { name: 'fast', testMatch: 'fast.spec.mjs' },
    { name: 'legit', testMatch: 'legit.spec.mjs' },
    { name: 'phone', testMatch: 'phone.spec.mjs' },
    { name: 'parts', testMatch: /(bot|coop|coop-game|phones|otel|sound)\.spec\.mjs/ },
  ],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    channel: 'chrome',
    viewport: { width: 800, height: 600 },
    headless: !watch,
    screenshot: 'only-on-failure',
    launchOptions: { args: ['--enable-unsafe-webgpu', watch ? '--autoplay-policy=no-user-gesture-required' : '--mute-audio'] },
  },
  webServer: {
    command: `python3 tools/serve.py --port ${port} --phones --phones-bind 127.0.0.1 --phones-port ${port + 50} --dir ${process.env.FSA_DIR || 'build/web'} ${iso}`,
    cwd: '../..',
    port,
  },
});
