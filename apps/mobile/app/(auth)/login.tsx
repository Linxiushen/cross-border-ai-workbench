import { useState } from 'react';
import { router, Link } from 'expo-router';
import { View, Text, TextInput, TouchableOpacity, StyleSheet, KeyboardAvoidingView, Platform } from 'react-native';
import { NeptuneClient } from '@neptune-ai/sdk';
import { saveTokens } from '../../lib/client';

const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3001';

export default function LoginScreen() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const onLogin = async () => {
    setLoading(true); setErr(null);
    try {
      const c = new NeptuneClient({ apiUrl: API_URL });
      const r = await c.login(email, password);
      await saveTokens(r.accessToken, r.refreshToken);
      router.replace('/(tabs)/chat');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView style={s.container} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Text style={s.brand}>Neptune.AI</Text>
      <Text style={s.subtitle}>跨境电商 AI 一站式平台</Text>
      <View style={s.form}>
        <TextInput style={s.input} placeholder="邮箱" autoCapitalize="none" keyboardType="email-address"
          value={email} onChangeText={setEmail} />
        <TextInput style={s.input} placeholder="密码" secureTextEntry value={password} onChangeText={setPassword} />
        {err && <Text style={s.err}>{err}</Text>}
        <TouchableOpacity style={s.btn} onPress={onLogin} disabled={loading}>
          <Text style={s.btnText}>{loading ? '登录中…' : '登录'}</Text>
        </TouchableOpacity>
        <Link href="/(auth)/register" style={s.link}>没有账号？免费注册</Link>
      </View>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FAF9F5', padding: 24, paddingTop: 80 },
  brand:     { fontSize: 32, fontWeight: '600', color: '#1F1E1D' },
  subtitle:  { fontSize: 14, color: '#6B6862', marginTop: 4 },
  form:      { marginTop: 40 },
  input:     {
    backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E5E0D5',
    borderRadius: 12, padding: 14, fontSize: 15, marginBottom: 12,
  },
  err:       { color: '#B5532F', fontSize: 13, marginBottom: 8 },
  btn:       { backgroundColor: '#1F1E1D', padding: 14, borderRadius: 12, alignItems: 'center', marginTop: 8 },
  btnText:   { color: '#FAF9F5', fontSize: 15, fontWeight: '500' },
  link:      { color: '#CC785C', textAlign: 'center', marginTop: 20, fontSize: 13 },
});
