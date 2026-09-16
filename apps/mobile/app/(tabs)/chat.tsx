import { useEffect, useRef, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, ScrollView, StyleSheet, Image,
  KeyboardAvoidingView, Platform, ActivityIndicator, Alert,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { getClient } from '../../lib/client';

interface PendingAttachment {
  uri: string;
  mimeType: string;
  fileName: string;
  size?: number;
  assetId?: string;
  cdnUrl?: string;
}

interface Turn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  attachments?: PendingAttachment[];
  tools: string[];
}

const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3001';

export default function ChatScreen() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [pendingFiles, setPendingFiles] = useState<PendingAttachment[]>([]);
  const [busy, setBusy] = useState(false);
  const scrollRef = useRef<ScrollView>(null);

  useEffect(() => {
    scrollRef.current?.scrollToEnd({ animated: true });
  }, [turns]);

  const pickImage = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('需要相册权限', '请到设置开启');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsEditing: false,
      quality: 0.9,
    });
    if (result.canceled || !result.assets[0]) return;
    const asset = result.assets[0];
    setPendingFiles((arr) => [
      ...arr,
      {
        uri: asset.uri,
        mimeType: asset.mimeType ?? 'image/jpeg',
        fileName: asset.fileName ?? `mobile-${Date.now()}.jpg`,
        size: asset.fileSize,
      },
    ]);
  };

  /** 把本地文件 → 后端 presign → 上传到 MinIO → 返回 cdnUrl */
  const uploadPending = async (): Promise<PendingAttachment[]> => {
    if (pendingFiles.length === 0) return [];
    const client = await getClient();
    const access = (client as any).accessToken as string;
    const uploaded: PendingAttachment[] = [];
    for (const f of pendingFiles) {
      const r = await fetch(`${API_URL}/api/v1/assets/upload-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${access}` },
        body: JSON.stringify({ filename: f.fileName, mimeType: f.mimeType, sizeBytes: f.size ?? 0 }),
      });
      if (!r.ok) throw new Error(`presign failed: ${r.status}`);
      const intent = await r.json();
      // upload binary
      const fileResp = await fetch(f.uri);
      const blob = await fileResp.blob();
      const put = await fetch(intent.uploadUrl, { method: 'PUT', headers: { 'Content-Type': f.mimeType }, body: blob });
      if (!put.ok) throw new Error(`upload failed: ${put.status}`);
      await fetch(`${API_URL}/api/v1/assets/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${access}` },
        body: JSON.stringify({ assetId: intent.assetId }),
      });
      uploaded.push({ ...f, assetId: intent.assetId, cdnUrl: intent.publicUrl });
    }
    return uploaded;
  };

  const send = async () => {
    const text = input.trim();
    if ((!text && pendingFiles.length === 0) || busy) return;

    let uploadedAttachments: PendingAttachment[] = [];
    setBusy(true);
    try {
      uploadedAttachments = await uploadPending();
    } catch (e: any) {
      Alert.alert('上传失败', e.message);
      setBusy(false);
      return;
    }

    const userTurn: Turn = {
      id: Date.now().toString(),
      role: 'user',
      text,
      attachments: uploadedAttachments,
      tools: [],
    };
    const assistantTurn: Turn = {
      id: (Date.now() + 1).toString(),
      role: 'assistant',
      text: '',
      tools: [],
    };
    setTurns((t) => [...t, userTurn, assistantTurn]);
    setInput('');
    setPendingFiles([]);

    try {
      const client = await getClient();
      for await (const event of client.chat(text, {
        attachments: uploadedAttachments.map((a) => ({ assetId: a.assetId!, cdnUrl: a.cdnUrl!, mimeType: a.mimeType })),
      })) {
        setTurns((prev) => {
          const next = [...prev];
          const turn = next[next.length - 1];
          if (event.type === 'text_delta') turn.text += event.delta ?? '';
          if (event.type === 'tool_use_start') turn.tools.push((event as any).name);
          return next;
        });
      }
    } catch (e: any) {
      setTurns((prev) => {
        const next = [...prev];
        next[next.length - 1].text = `✗ ${e.message}`;
        return next;
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={s.container} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView ref={scrollRef} style={s.scroll} contentContainerStyle={s.scrollContent}>
        {turns.length === 0 && (
          <View style={s.empty}>
            <Text style={s.emptyTitle}>早上好 👋</Text>
            <Text style={s.emptySub}>试试: "帮我做无线耳机选品"</Text>
          </View>
        )}
        {turns.map((t) => (
          <View key={t.id} style={[s.bubble, t.role === 'user' ? s.userBubble : s.assistantBubble]}>
            {t.attachments && t.attachments.length > 0 && (
              <View style={s.attachRow}>
                {t.attachments.map((a, i) => (
                  <Image key={i} source={{ uri: a.uri }} style={s.attachThumb} />
                ))}
              </View>
            )}
            {t.tools.length > 0 && <Text style={s.tools}>{t.tools.map((x) => `→ ${x}`).join('  ')}</Text>}
            <Text style={s.bubbleText}>{t.text || (busy && t.role === 'assistant' ? '...' : '')}</Text>
          </View>
        ))}
      </ScrollView>

      {pendingFiles.length > 0 && (
        <View style={s.pendingRow}>
          {pendingFiles.map((f, i) => (
            <View key={i} style={s.pendingItem}>
              <Image source={{ uri: f.uri }} style={s.pendingThumb} />
              <TouchableOpacity
                style={s.pendingX}
                onPress={() => setPendingFiles((arr) => arr.filter((_, j) => j !== i))}
              >
                <Text style={{ color: '#fff', fontSize: 12 }}>×</Text>
              </TouchableOpacity>
            </View>
          ))}
        </View>
      )}

      <View style={s.inputBar}>
        <TouchableOpacity style={s.attachBtn} onPress={pickImage} disabled={busy}>
          <Text style={{ fontSize: 20 }}>📎</Text>
        </TouchableOpacity>
        <TextInput
          style={s.input}
          value={input}
          onChangeText={setInput}
          placeholder="问 Neptune..."
          editable={!busy}
          multiline
          onSubmitEditing={send}
          returnKeyType="send"
        />
        <TouchableOpacity style={s.sendBtn} onPress={send} disabled={busy || (!input.trim() && pendingFiles.length === 0)}>
          {busy ? <ActivityIndicator color="#FAF9F5" /> : <Text style={s.sendText}>↑</Text>}
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FAF9F5' },
  scroll: { flex: 1 },
  scrollContent: { padding: 16, paddingBottom: 24 },
  empty: { paddingTop: 80, alignItems: 'center' },
  emptyTitle: { fontSize: 28, fontWeight: '600', color: '#1F1E1D' },
  emptySub: { fontSize: 14, color: '#8A857F', marginTop: 8 },
  bubble: { padding: 12, borderRadius: 12, marginVertical: 4, maxWidth: '90%' },
  userBubble: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E5E0D5', alignSelf: 'flex-end' },
  assistantBubble: { backgroundColor: 'transparent', alignSelf: 'flex-start' },
  bubbleText: { color: '#1F1E1D', fontSize: 15, lineHeight: 22 },
  attachRow: { flexDirection: 'row', gap: 6, marginBottom: 8 },
  attachThumb: { width: 60, height: 60, borderRadius: 8 },
  tools: { color: '#CC785C', fontSize: 11, marginBottom: 6, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  pendingRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingTop: 8 },
  pendingItem: { position: 'relative' },
  pendingThumb: { width: 50, height: 50, borderRadius: 8, borderWidth: 1, borderColor: '#E5E0D5' },
  pendingX: { position: 'absolute', top: -6, right: -6, width: 18, height: 18, borderRadius: 9, backgroundColor: '#1F1E1D', justifyContent: 'center', alignItems: 'center' },
  inputBar: { flexDirection: 'row', padding: 12, borderTopWidth: 1, borderTopColor: '#E5E0D5', backgroundColor: '#FAF9F5', alignItems: 'flex-end' },
  attachBtn: { width: 40, height: 40, justifyContent: 'center', alignItems: 'center', marginRight: 6 },
  input: { flex: 1, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E5E0D5', borderRadius: 18, paddingHorizontal: 16, paddingVertical: 10, fontSize: 15, maxHeight: 100 },
  sendBtn: { width: 40, height: 40, backgroundColor: '#1F1E1D', borderRadius: 20, justifyContent: 'center', alignItems: 'center', marginLeft: 8 },
  sendText: { color: '#FAF9F5', fontSize: 18 },
});
