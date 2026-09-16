import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

export default function RootLayout() {
  return (
    <>
      <StatusBar style="dark" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: '#FAF9F5' },
          headerTintColor: '#1F1E1D',
          headerTitleStyle: { fontWeight: '600' },
          contentStyle: { backgroundColor: '#FAF9F5' },
        }}
      >
        <Stack.Screen name="(auth)/login" options={{ title: 'Sign in' }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      </Stack>
    </>
  );
}
