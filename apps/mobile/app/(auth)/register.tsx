import { useState } from 'react';
import { router } from 'expo-router';
import { View, Text, TextInput, TouchableOpacity, StyleSheet } from 'react-native';
import { NeptuneClient } from '@neptune-ai/sdk';
import { saveTokens } from '../../lib/client';

const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3001';

export default function RegisterScreen() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const onSubmit = async () => {
    setLoading(true); setErr(null);
    try {
      const c = new NeptuneClient({ apiUrl: API_URL });
      const r = await c.register(email, password);
      await saveTokens(r.accessToken, r.refreshToken);
      router.replace('/(tabs)/chat');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <View style={s.container}>
      <Text style={s.brand}>开始你的跨境之旅</Text>
      <Text style={s.subtitle}>注册即送 5,000 积分 · 7 天试用</Text>
      <View style={{ marginTop: 32 }}>
        <TextInput style={s.input} placeholder="邮箱" autoCapitalize="none" keyboardType="email-address"
          value={email} onChangeText={setEmail} />
        <TextInput style={s.input} placeholder="密码 (≥ 8 位)" secureTextEntry value={password} onChangeText={setPassword} />
        {err && <Text style={s.err}>{err}</Text>}
        <TouchableOpacity style={s.btn} onPress={onSubmit} disabled={loading}>
          <Text style={s.btnText}>{loading ? '注册中…' : '免费注册'}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FAF9F5', padding: 24, paddingTop: 60 },
  brand:     { fontSize: 24, fontWeight: '600', color: '#1F1E1D' },
  subtitle:  { fontSize: 14, color: '#6B6862', marginTop: 4 },
  input:     { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E5E0D5', borderRadius: 12, padding: 14, fontSize: 15, marginBottom: 12 },
  err:       { color: '#B5532F', fontSize: 13, marginBottom: 8 },
  btn:       { backgroundColor: '#1F1E1D', padding: 14, borderRadius: 12, alignItems: 'center', marginTop: 8 },
  btnText:   { color: '#FAF9F5', fontSize: 15, fontWeight: '500' },
});
