#!/usr/bin/env node
// Builds the app for the Android emulator, installs it and opens it.
//
//   node scripts/run-android.mjs                debug build, with Metro in the foreground
//   node scripts/run-android.mjs --no-bundler   debug build, Metro started some other way
//   node scripts/run-android.mjs --release      release build with its JavaScript inside,
//                                               signed with the debug keystore
//   OVERSEER_ANDROID_AVD=Other_AVD node scripts/run-android.mjs
//
// Needs ANDROID_HOME, and a JDK 17 in JAVA_HOME and first on the PATH (see README.md).
// It uses Overseer's own virtual device and no other: it starts it when it is not running and
// talks only to the emulator that reports that name.
//
// Why not `expo run:android`: it brings the emulator's window forward with AppleScript, which
// needs the Mac's Automation permission and otherwise waits two minutes before the app opens.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { androidTarget } from './lib/android-target.mjs';
import { qualifiedAndroidArtifact, prepareAndroidBuild } from './lib/android-artifact.mjs';
import path from 'node:path';
import process from 'node:process';

import {
  BUNDLE_ID,
  METRO_PORT,
  androidLaunchArguments,
  RunError,
  attempt,
  ensureNativeProject,
  followMetro,
  main,
  parseArgs,
  phoneRoot,
  read,
  run,
  runLogged,
  startMetro,
  stopMetro,
  timed,
} from './lib/run-shared.mjs';

const target = androidTarget();
const avd = target.avd;
const sdk = process.env.ANDROID_HOME;
const adb = sdk ? path.join(sdk, 'platform-tools', 'adb') : 'adb';
const adbRead = args => read(adb, target.args(args));
const adbAttempt = args => attempt(adb, target.args(args));
const adbRun = (args, options) => run(adb, target.args(args), options);

function checkEnvironment() {
  if (!sdk || !fs.existsSync(path.join(sdk, 'platform-tools'))) {
    throw new RunError('ANDROID_HOME is not set to an Android SDK. See README.md.');
  }
  const java = attempt('java', ['-version']);
  const major = /version "(\d+)/.exec(java.output)?.[1];
  if (!java.ok || major !== '17') {
    throw new RunError(
      `Gradle needs JDK 17 first on the PATH; found ${major ? `JDK ${major}` : 'no java'}. See README.md.`,
    );
  }
}

/** The serial of the running emulator that reports the name of our virtual device. */
function findEmulator() {
  if (target.strict) {
    const found = adbRead(['emu', 'avd', 'name']).split('\n')[0].trim();
    if (found !== avd) throw new RunError('private emulator identity changed; no fallback is permitted');
    return target.serial;
  }
  const serials = adbRead(['devices'])
    .split('\n')
    .map((line) => /^(emulator-\d+)\s+device$/.exec(line.trim())?.[1])
    .filter(Boolean);
  return serials.find((serial) => {
    const name = adbAttempt(['-s', serial, 'emu', 'avd', 'name']);
    return name.ok && name.output.split('\n')[0].trim() === avd;
  });
}

async function ensureEmulator() {
  let serial = findEmulator();
  if (!serial) {
    const known = read(path.join(sdk, 'emulator', 'emulator'), ['-list-avds']).split('\n');
    if (!known.some((name) => name.trim() === avd)) {
      throw new RunError(
        `the virtual device ${avd} does not exist. See README.md for how it is created.`,
      );
    }
    console.log(`Starting the emulator ${avd}`);
    const emulator = spawn(
      path.join(sdk, 'emulator', 'emulator'),
      // Without a window when asked (the scenario run asks): a windowed emulator waits for the
      // Mac's display, and hangs while it is asleep.
      [
        '-avd',
        avd,
        '-gpu',
        'host',
        '-no-boot-anim',
        ...(process.env.OVERSEER_EMULATOR_HEADLESS === '1' ? ['-no-window'] : []),
      ],
      {
        detached: true,
        stdio: 'ignore',
      },
    );
    emulator.unref();
  }
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    serial = serial ?? findEmulator();
    if (serial) {
      const booted = adbAttempt(['-s', serial, 'shell', 'getprop', 'sys.boot_completed']);
      if (booted.ok && booted.output.trim() === '1') return serial;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new RunError(`the emulator ${avd} did not finish starting within three minutes`);
}

main(async () => {
  const artifact = qualifiedAndroidArtifact(target, path.dirname(phoneRoot));
  if (process.argv.length === 3 && process.argv[2] === '--stop') {
    checkEnvironment();
    const serial = findEmulator();
    if (serial) adbAttempt(['-s', serial, 'shell', 'am', 'force-stop', BUNDLE_ID]);
    return;
  }
  const options = parseArgs(process.argv.slice(2));
  const variant = options.release ? 'release' : 'debug';
  if (artifact && options.release) throw new RunError('Qualified Android APK is debug only');
  if (target.strict && !fs.existsSync(path.join(phoneRoot, 'node_modules', '.bin', 'expo'))) throw new RunError('private qualification requires preinstalled pinned Expo dependencies; no download fallback');
  checkEnvironment();
  const serial = await ensureEmulator();
  const abi = adbRead(['-s', serial, 'shell', 'getprop', 'ro.product.cpu.abi']).trim();
  console.log(`Emulator: ${avd} (${serial}, ${abi})`);

  await prepareAndroidBuild(artifact, async () => {
    ensureNativeProject('android');

    const task = options.release ? ':app:assembleRelease' : ':app:assembleDebug';
    await timed(`gradle ${task}`, () =>
      runLogged(
        './gradlew',
        [task, `-PreactNativeArchitectures=${abi}`, '--console=plain', ...(target.strict ? ['--offline', '--no-daemon', '--max-workers=2', '-Pandroid.builder.sdkDownload=false'] : [])],
        path.join(phoneRoot, 'android', 'build', `gradle-${variant}.log`),
        { cwd: path.join(phoneRoot, 'android') },
      ),
    );
  });
  if (artifact) {
    if (abi !== artifact.architecture) throw new RunError('Qualified Android APK architecture changed');
    console.log(`Qualified prebuilt APK reused: ${artifact.apkSha256}; no native generation or Gradle`);
  }
  const apk = artifact?.apk || path.join(
    phoneRoot,
    'android',
    'app',
    'build',
    'outputs',
    'apk',
    variant,
    `app-${variant}.apk`,
  );
  const aapt = fs
    .readdirSync(path.join(sdk, 'build-tools'))
    .sort()
    .map((version) => path.join(sdk, 'build-tools', version, 'aapt2'))
    .findLast((tool) => fs.existsSync(tool));
  if (!aapt) throw new RunError('no aapt2 in the build tools of ANDROID_HOME');
  const badging = read(aapt, ['dump', 'badging', apk]);
  const appId = /package: name='([^']+)'/.exec(badging)?.[1];
  const activity = /launchable-activity: name='([^']+)'/.exec(badging)?.[1];
  if (!appId || !activity) throw new RunError(`could not read the package and activity of ${apk}`);

  adbAttempt(['-s', serial, 'shell', 'am', 'force-stop', appId]);
  adbRun(['-s', serial, 'install', '-r', apk]);
  let metro = null;
  try {
    if (options.bundler) {
      metro = await startMetro({ allowExisting: !options.freshMetro });
      // The debug app asks for Metro on its own localhost; this sends that to the Mac.
      adbRun(['-s', serial, 'reverse', `tcp:${METRO_PORT}`, `tcp:${METRO_PORT}`]);
    }
    adbRun(
      [
        '-s',
        serial,
        'shell',
        'am',
        'start',
        '-n',
        `${appId}/${activity}`,
        ...androidLaunchArguments(options.instancePin),
      ],
      {
        stdio: 'ignore',
      },
    );
    console.log(`${appId} (${variant}) is open on ${avd}`);
    await followMetro(metro);
  } finally {
    await stopMetro(metro);
  }
});
