import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Logo, Screen } from '@/components/ui';
import { Brand, Radius, Spacing } from '@/constants/theme';
import { isWeb } from '@/lib/config';

const SLIDES = [
  {
    title: 'Scan anything',
    body: 'Point the back camera at a document or a printed photo. FourScan finds the edges for you.',
  },
  {
    title: 'Searchable PDFs, crisp photos',
    body: 'Documents become PDFs and photographs are saved as JPEG images.',
  },
  {
    title: 'Saved to your Google Drive',
    body: 'Everything goes to a FourScan folder in your own Drive. Only you own your files.',
  },
];

const WEB_SLIDE = {
  title: 'FourScan Web',
  body: 'Browse, search and preview the scans that the FourScan app saved to your Google Drive.',
};

export default function Welcome() {
  const [index, setIndex] = useState(0);
  const slides = isWeb ? [WEB_SLIDE] : SLIDES;
  const slide = slides[index];
  const last = index === slides.length - 1;

  return (
    <Screen style={styles.container}>
      <View style={styles.hero}>
        <Logo size={88} />
        <ThemedText type="subtitle" style={styles.center}>
          {slide.title}
        </ThemedText>
        <ThemedText themeColor="textSecondary" style={styles.center}>
          {slide.body}
        </ThemedText>
        {slides.length > 1 && (
          <View style={styles.dots}>
            {slides.map((s, i) => (
              <View
                key={s.title}
                style={[styles.dot, { backgroundColor: i === index ? Brand.ember : '#C9CED6' }]}
              />
            ))}
          </View>
        )}
      </View>
      <Button
        title={last ? 'Get started' : 'Continue'}
        onPress={() => (last ? router.push('/sign-in') : setIndex(index + 1))}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  container: { justifyContent: 'space-between', maxWidth: 520 },
  hero: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.three },
  center: { textAlign: 'center' },
  dots: { flexDirection: 'row', gap: Spacing.two, marginTop: Spacing.three },
  dot: { width: 8, height: 8, borderRadius: Radius.pill },
});
