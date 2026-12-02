// Keeps the builder's folders out of the iOS app (AC-330).
//
// Two things in a Release build otherwise carry absolute paths under the builder's home:
//
//   - `__FILE__` in the Objective-C++ of React Native libraries (RCTAssert, RCTLog: react-native-
//     screens, -svg, -gesture-handler, the generated code under ios/build). The Podfile's
//     post_install adds `-ffile-prefix-map` to every pod target, so those strings read `./node_modules/…`.
//   - The Hermes bytecode in main.jsbundle records the path hermesc was given for the Metro
//     bundle. `.xcode.env` points HERMES_CLI_PATH at scripts/hermesc-relative.sh, which runs the
//     pods' hermesc on the same file by its name alone.
//
// scripts/release/check --artifacts on a phone build shows the result.

const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod } = require('expo/config-plugins');

const MARK =
  '# Overseer (AC-330): no builder paths in __FILE__ strings (plugins/with-release-paths.js).';
const POD_SNIPPET = `
    ${MARK}
    phone_root = File.expand_path('..', __dir__)
    path_maps = ["-ffile-prefix-map=#{Dir.home}=/home", "-ffile-prefix-map=#{phone_root}=."].join(' ')
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |build|
        %w[OTHER_CFLAGS OTHER_CPLUSPLUSFLAGS].each do |key|
          flags = build.build_settings[key] || '$(inherited)'
          flags = flags.join(' ') if flags.is_a?(Array)
          build.build_settings[key] = "#{flags} #{path_maps}" unless flags.include?('-ffile-prefix-map=')
        end
      end
    end
`;
const ENV_MARK =
  '# Overseer (AC-330): hermesc gets the bundle by its name, not its path (plugins/with-release-paths.js).';
const ENV_SNIPPET = `\n${ENV_MARK}\nexport HERMES_CLI_PATH="$PROJECT_DIR/../scripts/hermesc-relative.sh"\n`;

/** The Podfile with the prefix maps added at the start of its post_install block. */
function addPathMaps(podfile) {
  if (podfile.includes(MARK)) return podfile;
  const hook = /^(\s*post_install do \|installer\|\s*\n)/m;
  if (!hook.test(podfile))
    throw new Error('with-release-paths: the Podfile has no post_install block');
  return podfile.replace(hook, `$1${POD_SNIPPET}`);
}

/** .xcode.env with HERMES_CLI_PATH pointing at the wrapper. */
function addHermesWrapper(env) {
  return env.includes(ENV_MARK) ? env : env.replace(/\n*$/, '\n') + ENV_SNIPPET;
}

const withReleasePaths = (config) =>
  withDangerousMod(config, [
    'ios',
    (cfg) => {
      const ios = cfg.modRequest.platformProjectRoot;
      const podfile = path.join(ios, 'Podfile');
      fs.writeFileSync(podfile, addPathMaps(fs.readFileSync(podfile, 'utf8')));
      const env = path.join(ios, '.xcode.env');
      fs.writeFileSync(
        env,
        addHermesWrapper(fs.existsSync(env) ? fs.readFileSync(env, 'utf8') : ''),
      );
      return cfg;
    },
  ]);

module.exports = withReleasePaths;
module.exports.addPathMaps = addPathMaps;
module.exports.addHermesWrapper = addHermesWrapper;
