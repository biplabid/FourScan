import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';

export const GOOGLE_WEB_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ?? '';
export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:8000').replace(/\/$/, '');

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

/** Expo Go cannot load the native Google Sign-In module; it needs a development build. */
export const isExpoGo = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

export const isWeb = Platform.OS === 'web';

/** Name of the app's folder in the user's Drive and the appProperties key that tags it. */
export const DRIVE_ROOT_NAME = 'FourScan';
export const DRIVE_APP_KEY = 'fourscan';
