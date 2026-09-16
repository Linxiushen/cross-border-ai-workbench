import * as SecureStore from 'expo-secure-store';
import { NeptuneClient } from '@neptune-ai/sdk';

const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3001';

let cached: NeptuneClient | null = null;

export async function getClient(): Promise<NeptuneClient> {
  if (cached) return cached;
  const access = await SecureStore.getItemAsync('access_token');
  const refresh = await SecureStore.getItemAsync('refresh_token');
  cached = new NeptuneClient({
    apiUrl: API_URL,
    accessToken: access ?? undefined,
    refreshToken: refresh ?? undefined,
    onTokenRefresh: async (a, r) => {
      await SecureStore.setItemAsync('access_token', a);
      await SecureStore.setItemAsync('refresh_token', r);
    },
  });
  return cached;
}

export async function saveTokens(access: string, refresh: string) {
  await SecureStore.setItemAsync('access_token', access);
  await SecureStore.setItemAsync('refresh_token', refresh);
  cached = null; // 重建
}

export async function clearTokens() {
  await SecureStore.deleteItemAsync('access_token');
  await SecureStore.deleteItemAsync('refresh_token');
  cached = null;
}
