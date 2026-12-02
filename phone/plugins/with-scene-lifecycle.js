// Adopts UIKit's scene life cycle on iOS (UIApplicationSceneManifest and a scene delegate).
//
// An app built with the iOS 27 SDK (Xcode 27) that has no scene manifest stops at launch:
// UIKit traps in _UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption. Expo SDK 57's
// prebuild template still creates the window in the app delegate; SDK 58's template does this
// instead, and this plugin makes the same change to the SDK 57 template:
//
//   - Info.plist gets a single-window UIApplicationSceneManifest naming SceneDelegate.
//   - SceneDelegate.swift subclasses `ExpoAppSceneDelegate` (in `expo` since 57.0.x). It creates
//     the window from the scene, starts React Native in it, rebuilds the cold-start URL for
//     Linking.getInitialURL(), and re-feeds URL opens, user activities, quick actions and the
//     active/background/foreground events to the app delegate and its subscribers.
//   - AppDelegate keeps creating the React Native factory but no longer makes a window, and
//     conforms to `ExpoReactNativeFactoryProvider` so the scene delegate can reach the factory.
//
// Push registration and notification taps stay on the app delegate and the notification centre,
// which the scene life cycle does not change. Remove this plugin once the app is on Expo SDK 58.

const fs = require('node:fs');
const path = require('node:path');
const {
  IOSConfig,
  withAppDelegate,
  withDangerousMod,
  withInfoPlist,
  withXcodeProject,
} = require('expo/config-plugins');

const SCENE_DELEGATE_FILE = 'SceneDelegate.swift';

const SCENE_DELEGATE_SOURCE = `internal import Expo

// Written by phone/plugins/with-scene-lifecycle.js. ExpoAppSceneDelegate creates the window,
// starts React Native in it and forwards the scene's events to the app delegate.
@objc(SceneDelegate)
class SceneDelegate: ExpoAppSceneDelegate {
}
`;

const SCENE_MANIFEST = {
  UIApplicationSupportsMultipleScenes: false,
  UISceneConfigurations: {
    UIWindowSceneSessionRoleApplication: [
      {
        UISceneConfigurationName: 'Default Configuration',
        UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).SceneDelegate',
      },
    ],
  },
};

const CLASS_LINE = 'class AppDelegate: ExpoAppDelegate {';
const PROVIDER_CLASS_LINE = 'class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {';
// The template's window setup in application(_:didFinishLaunchingWithOptions:).
const WINDOW_SETUP =
  /\n#if os\(iOS\) \|\| os\(tvOS\)\n\s*window = UIWindow\(frame: UIScreen\.main\.bounds\)\n\s*factory\.startReactNative\([^)]*\)\n#endif\n/;
const WINDOW_SETUP_REPLACEMENT =
  '\n    // The window is created and React Native is started by SceneDelegate, under the\n' +
  '    // scene life cycle the iOS 27 SDK requires (plugins/with-scene-lifecycle.js).\n';

/** The template's AppDelegate.swift with the window moved to the scene delegate. */
function adoptSceneLifecycle(source) {
  if (source.includes(PROVIDER_CLASS_LINE) && !WINDOW_SETUP.test(source)) return source;
  if (!source.includes(CLASS_LINE) || !WINDOW_SETUP.test(source)) {
    throw new Error(
      'with-scene-lifecycle: AppDelegate.swift is not the Expo SDK 57 template this plugin expects. ' +
        'On Expo SDK 58 or later the template adopts the scene life cycle itself: remove this plugin.',
    );
  }
  return source
    .replace(CLASS_LINE, PROVIDER_CLASS_LINE)
    .replace(WINDOW_SETUP, WINDOW_SETUP_REPLACEMENT);
}

/** @param {import('expo/config').ExpoConfig} config */
function withSceneLifecycle(config) {
  config = withInfoPlist(config, (plistConfig) => {
    plistConfig.modResults.UIApplicationSceneManifest = SCENE_MANIFEST;
    return plistConfig;
  });

  config = withAppDelegate(config, (delegateConfig) => {
    if (delegateConfig.modResults.language !== 'swift') {
      throw new Error('with-scene-lifecycle: expected a Swift AppDelegate.');
    }
    delegateConfig.modResults.contents = adoptSceneLifecycle(delegateConfig.modResults.contents);
    return delegateConfig;
  });

  config = withDangerousMod(config, [
    'ios',
    (fileConfig) => {
      const { platformProjectRoot, projectName } = fileConfig.modRequest;
      fs.writeFileSync(
        path.join(platformProjectRoot, projectName, SCENE_DELEGATE_FILE),
        SCENE_DELEGATE_SOURCE,
      );
      return fileConfig;
    },
  ]);

  config = withXcodeProject(config, (projectConfig) => {
    const { projectName } = projectConfig.modRequest;
    const filepath = `${projectName}/${SCENE_DELEGATE_FILE}`;
    const project = projectConfig.modResults;
    if (!project.hasFile(filepath)) {
      IOSConfig.XcodeUtils.addBuildSourceFileToGroup({ filepath, groupName: projectName, project });
    }
    return projectConfig;
  });

  return config;
}

module.exports = withSceneLifecycle;
module.exports.adoptSceneLifecycle = adoptSceneLifecycle;
module.exports.SCENE_MANIFEST = SCENE_MANIFEST;
