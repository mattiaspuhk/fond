/**
 * pnpm prototype:app [--simulator <id>]
 *
 * Builds the iPhone app and opens it in the simulator. Uses the iPhone that is already open, or else the newest one.
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { address, command, DEFAULT_PORT, port, run, serverFolder, Stop } from '../src/prototype/setup.ts';

interface Device { udid: string; name: string; state: string; isAvailable: boolean }

const ios = join(serverFolder, '..', 'ios');
const built = join(ios, 'DerivedData');

await run(async () => {
  if (spawnSync('xcodebuild', ['-version'], { stdio: 'ignore' }).status !== 0) throw new Stop('Xcode is missing. Install it from the App Store, open it once, and run this again.');
  if (!(await fetch(`${address}/health`).catch(() => null))?.ok) console.log(`Fond isn't running yet. Start it in another window with: ${command('prototype')}`);

  const { udid, name, state } = pickSimulator();
  console.log(`Building the app for ${name}. The first time takes a few minutes...`);
  // What it prints is only of use when it fails: Xcode also writes lines about itself that look like something is wrong.
  const build = spawnSync('xcodebuild', ['build', '-project', join(ios, 'Fond.xcodeproj'), '-scheme', 'Fond', '-configuration', 'Debug', '-destination', `platform=iOS Simulator,id=${udid}`, '-derivedDataPath', built, '-skipPackagePluginValidation', '-quiet'], { encoding: 'utf8', maxBuffer: 100_000_000 });
  if (build.status !== 0) throw new Stop(`${build.stdout}${build.stderr}\nThe app didn't build. The lines above say why.`);

  const app = join(built, 'Build', 'Products', 'Debug-iphonesimulator', 'Fond.app');
  const id = spawnSync('plutil', ['-extract', 'CFBundleIdentifier', 'raw', join(app, 'Info.plist')], { encoding: 'utf8' }).stdout.trim();
  if (state !== 'Booted') must('xcrun', ['simctl', 'bootstatus', udid, '-b'], 'The simulator didn\'t start.');
  must('xcrun', ['simctl', 'install', udid, app], 'The app couldn\'t be installed in the simulator.');
  const server: Record<string, string> = port === DEFAULT_PORT ? {} : { SIMCTL_CHILD_FOND_LOCAL_SERVER: address };
  must('xcrun', ['simctl', 'launch', '--terminate-running-process', udid, id], 'The app didn\'t open.', server);
  console.log(showWindow() ? 'Fond is open in the simulator. Tap "Use Fond on this Mac".' : 'Fond runs in the simulator, but its window didn\'t open. In Xcode, choose Xcode > Open Developer Tool to see it.');
});

/** A simulator can run without a window. Since Xcode 27 that window is Device Hub, before it was Simulator. */
function showWindow(): boolean {
  return ['com.apple.dt.Devices', 'com.apple.iphonesimulator'].some((id) => spawnSync('open', ['-b', id], { stdio: 'ignore' }).status === 0);
}

function pickSimulator(): Device {
  const { devices } = JSON.parse(spawnSync('xcrun', ['simctl', 'list', 'devices', 'available', '-j'], { encoding: 'utf8', maxBuffer: 10_000_000 }).stdout) as { devices: Record<string, Device[]> };
  // Newest iOS first.
  const all = Object.entries(devices).filter(([runtime]) => runtime.includes('.iOS-')).sort(([a], [b]) => b.localeCompare(a, 'en', { numeric: true })).flatMap(([, list]) => list);
  const wanted = process.argv.includes('--simulator') ? process.argv[process.argv.indexOf('--simulator') + 1] : undefined;
  const iPhones = all.filter((device) => device.name.startsWith('iPhone'));
  const found = wanted ? all.find((device) => device.udid === wanted) : (iPhones.find((device) => device.state === 'Booted') ?? iPhones[0]);
  if (!found) throw new Stop(wanted ? 'There is no simulator with that ID. "xcrun simctl list devices" shows them.' : 'There is no iPhone simulator. In Xcode, open Settings > Components and add an iOS one.');
  return found;
}

function must(program: string, args: string[], otherwise: string, more: Record<string, string> = {}): void {
  if (spawnSync(program, args, { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, ...more } }).status !== 0) throw new Stop(otherwise);
}
