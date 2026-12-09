import type { ConfigContext, ExpoConfig } from 'expo/config';

const APP_ID = 'com.biplab.fourscan';

// The Google Sign-In config plugin is only needed on iOS, and it requires the
// reversed iOS OAuth client ID. Until the iOS client exists, leave it out.
const iosUrlScheme = process.env.GOOGLE_IOS_URL_SCHEME;

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'FourScan',
  slug: 'fourscan',
  version: '0.4.0',
  orientation: 'portrait',
  icon: './assets/images/icon.png',
  scheme: 'fourscan',
  userInterfaceStyle: 'automatic',
  ios: {
    bundleIdentifier: APP_ID,
    supportsTablet: true,
    infoPlist: {
      NSCameraUsageDescription: 'FourScan uses your camera to scan documents and photos.',
    },
  },
  android: {
    package: APP_ID,
    adaptiveIcon: {
      backgroundColor: '#14161C',
      foregroundImage: './assets/images/android-icon-foreground.png',
      backgroundImage: './assets/images/android-icon-background.png',
      monochromeImage: './assets/images/android-icon-monochrome.png',
    },
    predictiveBackGestureEnabled: false,
  },
  web: {
    output: 'single',
    favicon: './assets/images/favicon.png',
    name: 'FourScan Web',
    themeColor: '#14161C',
  },
  plugins: [
    'expo-router',
    [
      'expo-splash-screen',
      {
        backgroundColor: '#14161C',
        image: './assets/images/splash-icon.png',
        imageWidth: 120,
      },
    ],
    [
      'expo-camera',
      {
        cameraPermission: 'FourScan uses your camera to scan documents and photos.',
        recordAudioAndroid: false,
      },
    ],
    'expo-secure-store',
    'expo-sharing',
    'expo-sqlite',
    // Uploads the queue while the app is closed (iOS background modes, Android WorkManager).
    'expo-background-task',
    // Android 8.0+: needed by on-device Gemini Nano (ML Kit GenAI, modules/fourscan-genai).
    [
      'expo-build-properties',
      {
        android: {
          minSdkVersion: 26,
          // Release builds shrink code with R8. WorkManager (used by expo-background-task)
          // creates its Room database by reflection, so keep those constructors; without
          // this the preview/production app crashes on launch (debug builds are unaffected).
          extraProguardRules: [
            '-keep class * extends androidx.room.RoomDatabase { <init>(...); }',
            '-keep class androidx.work.impl.WorkDatabase_Impl { *; }',
          ].join('\n'),
        },
      },
    ],
    ...(iosUrlScheme
      ? [['@react-native-google-signin/google-signin', { iosUrlScheme }] as [string, object]]
      : []),
  ],
  owner: 'biplabid',
  extra: {
    eas: { projectId: '654f9f5d-8622-4050-9aac-982fc28d94c8' },
  },
  experiments: {
    typedRoutes: true,
    reactCompiler: true,
  },
});
