import React, { useState } from 'react';
import { Pressable, ScrollView, StatusBar, StyleSheet, Text, useColorScheme, View } from 'react-native';

const API = 'https://jsonplaceholder.typicode.com';

type Action = { label: string; run: () => Promise<unknown> | unknown };

const actions: Action[] = [
  { label: 'GET with fetch', run: () => fetch(`${API}/todos/1`).then(r => r.json()) },
  {
    label: 'POST JSON with fetch',
    run: () =>
      fetch(`${API}/posts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'hello', body: 'from rn-debug-kit', userId: 1 }),
      }).then(r => r.json()),
  },
  {
    label: 'GET with XMLHttpRequest',
    run: () =>
      new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', `${API}/users/1`);
        xhr.onload = () => resolve(xhr.status);
        xhr.onerror = reject;
        xhr.send();
      }),
  },
  { label: 'Large response', run: () => fetch(`${API}/photos`).then(r => r.text()) },
  { label: '404 response', run: () => fetch(`${API}/does-not-exist`) },
  { label: 'Unreachable host', run: () => fetch('https://unreachable.invalid/') },
  { label: 'console.log an object', run: () => console.log('User loaded', { id: 1, name: 'Ada', tags: ['admin'], at: new Date() }) },
  { label: 'console.warn', run: () => console.warn('Slow render:', 'HomeScreen', 412, 'ms') },
  { label: 'console.error with Error', run: () => console.error('Request failed', new Error('Something went wrong')) },
];

export default function App() {
  const dark = useColorScheme() === 'dark';
  const [last, setLast] = useState('Tap a button, then watch the rn-debug-kit web UI.');
  const colors = dark ? { bg: '#111', text: '#eee', button: '#2a2f3a' } : { bg: '#fff', text: '#111', button: '#eef1f6' };

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} />
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={[styles.title, { color: colors.text }]}>rn-debug-kit example</Text>
        {actions.map(action => (
          <Pressable
            key={action.label}
            style={({ pressed }) => [styles.button, { backgroundColor: colors.button, opacity: pressed ? 0.6 : 1 }]}
            onPress={async () => {
              try {
                await action.run();
                setLast(`✓ ${action.label}`);
              } catch (error) {
                setLast(`✗ ${action.label}: ${String(error)}`);
              }
            }}>
            <Text style={{ color: colors.text }}>{action.label}</Text>
          </Pressable>
        ))}
        <Text style={[styles.status, { color: colors.text }]}>{last}</Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: 20, paddingTop: 64, gap: 10 },
  title: { fontSize: 22, fontWeight: '600', marginBottom: 8 },
  button: { paddingVertical: 12, paddingHorizontal: 14, borderRadius: 8 },
  status: { marginTop: 12, opacity: 0.7 },
});
