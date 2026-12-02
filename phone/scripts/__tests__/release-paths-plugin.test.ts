// The config plugin that keeps the builder's folders out of the iOS app (plugins/with-release-paths.js,
// AC-330): prefix maps for every pod target, and hermesc given the bundle by its name.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { addPathMaps, addHermesWrapper } = require('../../plugins/with-release-paths.js');

// The post_install block as Expo SDK 57's prebuild template writes it.
const PODFILE = `target 'Overseer' do
  post_install do |installer|
    react_native_post_install(
      installer,
      config[:reactNativePath],
      :mac_catalyst_enabled => false,
    )
  end
end
`;

describe('the release paths plugin', () => {
  it('adds the prefix maps at the start of post_install, once', () => {
    const once: string = addPathMaps(PODFILE);
    expect(once).toContain('-ffile-prefix-map=#{Dir.home}=/home');
    expect(once).toContain('-ffile-prefix-map=#{phone_root}=.');
    expect(once.indexOf('ffile-prefix-map')).toBeLessThan(
      once.indexOf('react_native_post_install'),
    );
    expect(addPathMaps(once)).toBe(once);
  });

  it('refuses a Podfile without post_install', () => {
    expect(() => addPathMaps("target 'Overseer' do\nend\n")).toThrow(/post_install/);
  });

  it('points HERMES_CLI_PATH at the wrapper in .xcode.env, once', () => {
    const env: string = addHermesWrapper('export NODE_BINARY=$(command -v node)\n');
    expect(env).toMatch(/^export NODE_BINARY/);
    expect(env).toContain('export HERMES_CLI_PATH="$PROJECT_DIR/../scripts/hermesc-relative.sh"');
    expect(addHermesWrapper(env)).toBe(env);
  });

  it('runs hermesc in the bundle folder with the file name alone', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermesc-relative-'));
    const fake = path.join(dir, 'hermesc');
    fs.writeFileSync(fake, '#!/bin/sh\necho "$(pwd -P)|$*"\n', { mode: 0o755 });
    const build = path.join(dir, 'build');
    fs.mkdirSync(build);
    fs.writeFileSync(path.join(build, 'main.jsbundle'), '1;\n');
    const script = path.join(__dirname, '..', 'hermesc-relative.sh');
    const result = spawnSync(
      script,
      ['-emit-binary', '-O', '-out', '/abs/out/main.jsbundle', path.join(build, 'main.jsbundle')],
      { encoding: 'utf8', env: { ...process.env, OVERSEER_HERMESC: fake } },
    );
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(
      `${fs.realpathSync(build)}|-emit-binary -O -out /abs/out/main.jsbundle main.jsbundle`,
    );
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
