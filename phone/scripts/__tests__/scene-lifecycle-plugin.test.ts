// The config plugin that adopts the scene life cycle (plugins/with-scene-lifecycle.js): an app
// built with the iOS 27 SDK and no scene manifest stops at launch.

const { adoptSceneLifecycle, SCENE_MANIFEST } = require('../../plugins/with-scene-lifecycle.js');

// application(_:didFinishLaunchingWithOptions:) as Expo SDK 57's prebuild template writes it.
const TEMPLATE = `@main
class AppDelegate: ExpoAppDelegate {
  var window: UIWindow?

  var reactNativeDelegate: ExpoReactNativeFactoryDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  public override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let delegate = ReactNativeDelegate()
    let factory = ExpoReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory

#if os(iOS) || os(tvOS)
    window = UIWindow(frame: UIScreen.main.bounds)
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
#endif

    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}
`;

describe('the scene life cycle plugin', () => {
  it('leaves the window to the scene delegate and hands it the factory', () => {
    const adopted: string = adoptSceneLifecycle(TEMPLATE);
    expect(adopted).toContain(
      'class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {',
    );
    expect(adopted).not.toContain('UIWindow(frame:');
    expect(adopted).not.toContain('startReactNative');
    expect(adopted).toContain('reactNativeFactory = factory');
    expect(adopted).toContain(
      'return super.application(application, didFinishLaunchingWithOptions',
    );
  });

  it('changes nothing the second time', () => {
    const once: string = adoptSceneLifecycle(TEMPLATE);
    expect(adoptSceneLifecycle(once)).toBe(once);
  });

  it('stops prebuild when the template is not the one it knows', () => {
    expect(() => adoptSceneLifecycle(TEMPLATE.replace('#if os(iOS) || os(tvOS)\n', ''))).toThrow(
      /not the Expo SDK 57 template/,
    );
  });

  it('declares one window scene with the scene delegate', () => {
    expect(SCENE_MANIFEST.UIApplicationSupportsMultipleScenes).toBe(false);
    expect(SCENE_MANIFEST.UISceneConfigurations.UIWindowSceneSessionRoleApplication).toEqual([
      {
        UISceneConfigurationName: 'Default Configuration',
        UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).SceneDelegate',
      },
    ]);
  });
});
