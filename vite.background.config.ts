// AI Website Modifier — background service-worker bundle entry config.
// Browser is selected via AWM_BROWSER=chrome|firefox (see scripts/build.mjs).
import { createExtensionConfigs } from './vite.shared.js';

const browser = process.env.AWM_BROWSER === 'firefox' ? 'firefox' : 'chrome';

export default createExtensionConfigs(browser)[0];
