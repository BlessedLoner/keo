import { Text, View } from 'react-native';
import { parseRich, type Inline } from '../lib/rich';
import { color, font, radius, space, type } from '../theme';

/** Keo's replies with light formatting: paragraphs, lists, headings, bold, italics, code. */
export function Rich({ text }: { text: string }) {
  return (
    <View style={{ gap: space.sm }}>
      {parseRich(text).map((b, i) => {
        if (b.kind === 'code')
          return (
            <View key={i} style={{ backgroundColor: color.glass2, borderRadius: radius.sm, padding: space.md }}>
              <Text selectable style={{ fontFamily: 'monospace', fontSize: 13, color: color.text }}>
                {b.text}
              </Text>
            </View>
          );
        if (b.kind === 'list')
          return (
            <View key={i} style={{ gap: 4 }}>
              {b.items.map((it, j) => (
                <View key={j} style={{ flexDirection: 'row', gap: space.sm }}>
                  <Text style={type.body}>{b.ordered ? `${j + 1}.` : '•'}</Text>
                  <Text selectable style={[type.body, { flex: 1 }]}>
                    <Spans spans={it} />
                  </Text>
                </View>
              ))}
            </View>
          );
        return (
          <Text key={i} selectable style={b.kind === 'heading' ? type.title : type.body}>
            <Spans spans={b.spans} />
          </Text>
        );
      })}
    </View>
  );
}

function Spans({ spans }: { spans: Inline[] }) {
  return (
    <>
      {spans.map((s, i) => (
        <Text key={i} style={s.bold ? { fontFamily: font.semibold } : s.italic ? { fontStyle: 'italic' } : s.code ? { fontFamily: 'monospace', backgroundColor: color.glass2 } : undefined}>
          {s.text}
        </Text>
      ))}
    </>
  );
}
