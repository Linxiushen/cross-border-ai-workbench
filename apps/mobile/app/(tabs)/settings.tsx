import { router } from 'expo-router';
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, Linking } from 'react-native';
import { clearTokens } from '../../lib/client';

const ITEMS = [
  { label: '我的钱包', onPress: () => Linking.openURL('http://localhost:3000/settings/billing') },
  { label: '长期记忆', onPress: () => Linking.openURL('http://localhost:3000/settings/memory') },
  { label: '工作流',   onPress: () => Linking.openURL('http://localhost:3000/workflows') },
  { label: '推广员',   onPress: () => Linking.openURL('http://localhost:3000/affiliate') },
  { label: '帮助文档', onPress: () => Linking.openURL('http://localhost:3000/blog') },
];

export default function SettingsScreen() {
  const logout = async () => {
    await clearTokens();
    router.replace('/(auth)/login');
  };

  return (
    <ScrollView style={s.container} contentContainerStyle={{ padding: 20 }}>
      <Text style={s.section}>账户</Text>
      <View style={s.card}>
        {ITEMS.map((item, i) => (
          <TouchableOpacity
            key={item.label}
            style={[s.row, i < ITEMS.length - 1 && s.rowBorder]}
            onPress={item.onPress}
          >
            <Text style={s.rowLabel}>{item.label}</Text>
            <Text style={s.chevron}>›</Text>
          </TouchableOpacity>
        ))}
      </View>

      <TouchableOpacity style={s.logout} onPress={logout}>
        <Text style={s.logoutText}>退出登录</Text>
      </TouchableOpacity>

      <Text style={s.version}>Neptune.AI mobile · v0.1.0</Text>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FAF9F5' },
  section:   { fontSize: 11, textTransform: 'uppercase', color: '#8A857F', marginBottom: 8, letterSpacing: 1 },
  card:      { backgroundColor: '#FFFFFF', borderRadius: 12, borderWidth: 1, borderColor: '#E5E0D5' },
  row:       { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16 },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: '#F5F2EA' },
  rowLabel:  { fontSize: 15, color: '#1F1E1D' },
  chevron:   { fontSize: 20, color: '#A8A39C' },
  logout:    { marginTop: 24, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: '#E5E0D5', alignItems: 'center' },
  logoutText:{ color: '#B5532F', fontSize: 15 },
  version:   { textAlign: 'center', marginTop: 40, fontSize: 11, color: '#A8A39C' },
});
