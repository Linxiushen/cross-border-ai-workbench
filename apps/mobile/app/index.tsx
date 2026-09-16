import { useEffect } from 'react';
import { router } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import { View, ActivityIndicator } from 'react-native';

export default function Index() {
  useEffect(() => {
    (async () => {
      const t = await SecureStore.getItemAsync('access_token');
      router.replace(t ? '/(tabs)/chat' : '/(auth)/login');
    })();
  }, []);

  return (
    <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#FAF9F5' }}>
      <ActivityIndicator color="#CC785C" />
    </View>
  );
}
