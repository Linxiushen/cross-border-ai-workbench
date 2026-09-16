import { Tabs } from 'expo-router';
import { Text } from 'react-native';

const Icon = ({ label, color }: { label: string; color: string }) => (
  <Text style={{ fontSize: 18, color }}>{label}</Text>
);

export default function TabsLayout() {
  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: '#CC785C',
        tabBarInactiveTintColor: '#8A857F',
        tabBarStyle: { backgroundColor: '#FFFFFF', borderTopColor: '#E5E0D5' },
        headerStyle: { backgroundColor: '#FAF9F5' },
        headerTitleStyle: { color: '#1F1E1D', fontWeight: '600' },
      }}
    >
      <Tabs.Screen name="chat"      options={{ title: '对话', tabBarIcon: ({ color }) => <Icon label="💬" color={color} /> }} />
      <Tabs.Screen name="dashboard" options={{ title: '仪表盘', tabBarIcon: ({ color }) => <Icon label="📊" color={color} /> }} />
      <Tabs.Screen name="settings"  options={{ title: '设置', tabBarIcon: ({ color }) => <Icon label="⚙️" color={color} /> }} />
    </Tabs>
  );
}
