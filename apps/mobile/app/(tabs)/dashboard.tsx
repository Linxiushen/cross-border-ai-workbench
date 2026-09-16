import { useEffect, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, ActivityIndicator } from 'react-native';
import { getClient } from '../../lib/client';

interface Kpi {
  balance: number;
  jobs7d: number;
  jobs30d: number;
  lifetimeRevenue: number;
  lifetimeOrders: number;
}

export default function DashboardScreen() {
  const [kpi, setKpi] = useState<Kpi | null>(null);
  const [me, setMe] = useState<{ email: string } | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const c = await getClient();
        const [meR, balanceR] = await Promise.all([c.me(), c.balance()]);
        setMe(meR);
        // Try analytics; fall back to balance only
        try {
          const k = await fetch(`${process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3001'}/api/v1/analytics/summary`, {
            headers: { Authorization: `Bearer ${(c as any).accessToken}` },
          }).then((r) => r.json());
          setKpi(k);
        } catch {
          setKpi({ balance: balanceR.credits, jobs7d: 0, jobs30d: 0, lifetimeRevenue: 0, lifetimeOrders: 0 });
        }
      } catch {}
    })();
  }, []);

  if (!kpi) return <View style={s.loading}><ActivityIndicator color="#CC785C" /></View>;

  return (
    <ScrollView style={s.container} contentContainerStyle={{ padding: 20 }}>
      <Text style={s.greeting}>欢迎回来 👋</Text>
      {me && <Text style={s.subtitle}>{me.email}</Text>}

      <View style={s.kpiGrid}>
        <Kpi label="积分余额" value={kpi.balance.toLocaleString()} highlight />
        <Kpi label="近 7 天任务" value={kpi.jobs7d.toString()} />
        <Kpi label="近 30 天任务" value={kpi.jobs30d.toString()} />
        <Kpi label="终身收入" value={`$${kpi.lifetimeRevenue.toFixed(2)}`} />
      </View>
    </ScrollView>
  );
}

function Kpi({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <View style={s.kpiCard}>
      <Text style={s.kpiLabel}>{label}</Text>
      <Text style={[s.kpiValue, highlight && { color: '#CC785C' }]}>{value}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FAF9F5' },
  loading: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#FAF9F5' },
  greeting: { fontSize: 26, fontWeight: '600', color: '#1F1E1D' },
  subtitle: { fontSize: 13, color: '#8A857F', marginTop: 4 },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 24 },
  kpiCard: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E5E0D5', borderRadius: 12, padding: 16, width: '47%' },
  kpiLabel: { fontSize: 11, textTransform: 'uppercase', color: '#8A857F', letterSpacing: 1 },
  kpiValue: { fontSize: 22, fontWeight: '600', color: '#1F1E1D', marginTop: 6 },
});
