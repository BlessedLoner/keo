import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';
import { draftText, parseRich, type Block, type Inline } from '../lib/rich';
import { color, font, radius, space, type } from '../theme';

/**
 * Keo's replies, laid out to be read on a phone: paragraphs with their own line breaks, headings,
 * lists, quotes, code, tables as one card per row, links you can tap, and email or message drafts in
 * their own card with a Copy button.
 */
export function Rich({ text }: { text: string }) {
  return (
    <View style={{ gap: space.md }}>
      {parseRich(text).map((b, i) => (
        <BlockView key={i} b={b} />
      ))}
    </View>
  );
}

function BlockView({ b }: { b: Block }) {
  if (b.kind === 'code')
    return (
      <View style={{ backgroundColor: color.glass2, borderRadius: radius.sm, padding: space.md }}>
        <Text selectable style={{ fontFamily: 'monospace', fontSize: 13, color: color.text }}>
          {b.text}
        </Text>
      </View>
    );
  if (b.kind === 'draft') return <Draft b={b} />;
  if (b.kind === 'table') return <Table b={b} />;
  if (b.kind === 'list')
    return (
      <View style={{ gap: 6 }}>
        {b.items.map((it, j) => (
          <View key={j} style={{ flexDirection: 'row', gap: space.sm }}>
            <Text style={[type.body, { color: color.text2, minWidth: 16 }]}>{b.ordered ? `${j + 1}.` : '•'}</Text>
            <Text selectable style={[type.body, { flex: 1 }]}>
              <Spans spans={it} />
            </Text>
          </View>
        ))}
      </View>
    );
  if (b.kind === 'quote')
    return (
      <View style={{ borderLeftWidth: 3, borderLeftColor: color.hair2, paddingLeft: space.md }}>
        <Text selectable style={[type.body, { color: color.text2 }]}>
          <Spans spans={b.spans} />
        </Text>
      </View>
    );
  return (
    <Text selectable style={b.kind === 'heading' ? [type.title, { marginTop: space.xs }] : type.body}>
      <Spans spans={b.spans} />
    </Text>
  );
}

/** A table on a phone: one card per row, the first column as its title, the others as labelled lines. */
function Table({ b }: { b: Extract<Block, { kind: 'table' }> }) {
  return (
    <View style={{ gap: space.sm }}>
      {b.rows.map((row, r) => (
        <View key={r} style={{ borderWidth: 1, borderColor: color.hair, borderRadius: radius.md, padding: space.md, gap: 6, backgroundColor: color.glass }}>
          <Text selectable style={[type.body, { fontFamily: font.semibold }]}>
            <Spans spans={row[0] ?? []} />
          </Text>
          {row.slice(1).map((cell, c) =>
            cell.some((s) => s.text.trim()) ? (
              <View key={c} style={{ gap: 2 }}>
                <Text style={[type.small, { fontSize: 12, color: color.text3, letterSpacing: 0.4 }]}>{(b.head[c + 1] ?? []).map((s) => s.text).join('').toUpperCase()}</Text>
                <Text selectable style={type.body}>
                  <Spans spans={cell} />
                </Text>
              </View>
            ) : null,
          )}
        </View>
      ))}
    </View>
  );
}

/** An email or message to send: set apart, with its subject on top and one tap to copy it whole. */
function Draft({ b }: { b: Extract<Block, { kind: 'draft' }> }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void Clipboard.setStringAsync(draftText(b)).then(() => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  return (
    <View style={{ borderWidth: 1, borderColor: color.hair2, borderRadius: radius.md, backgroundColor: color.glass2, overflow: 'hidden' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.md, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.hair, gap: space.sm }}>
        <Ionicons name="mail-outline" size={15} color={color.text3} />
        <Text style={[type.small, { flex: 1, color: color.text3, fontFamily: font.medium }]}>{b.subject ? 'Email draft' : 'Draft'}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Copy draft" onPress={copy} hitSlop={10} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={14} color={color.text2} />
          <Text style={[type.small, { color: color.text2 }]}>{copied ? 'Copied' : 'Copy'}</Text>
        </Pressable>
      </View>
      <View style={{ padding: space.md, gap: space.sm }}>
        {b.subject ? (
          <Text selectable style={[type.body, { fontFamily: font.semibold }]}>
            {b.subject}
          </Text>
        ) : null}
        {b.text.split(/\n{2,}/).map((p, k) => (
          <Text key={k} selectable style={type.body}>
            <Spans spans={parseRich(p).flatMap((x) => (x.kind === 'para' || x.kind === 'heading' || x.kind === 'quote' ? x.spans : [{ text: p }]))} />
          </Text>
        ))}
      </View>
    </View>
  );
}

function Spans({ spans }: { spans: Inline[] }) {
  return (
    <>
      {spans.map((s, i) => (
        <Text
          key={i}
          onPress={s.link ? () => void Linking.openURL(s.link!) : undefined}
          style={[
            s.bold ? { fontFamily: font.semibold } : null,
            s.italic ? { fontStyle: 'italic' } : null,
            s.code ? { fontFamily: 'monospace', backgroundColor: color.glass2 } : null,
            s.link ? { color: '#8fb8ff', textDecorationLine: 'underline' } : null,
          ]}
        >
          {s.text}
        </Text>
      ))}
    </>
  );
}
