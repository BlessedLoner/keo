import { Text, View } from 'react-native';
import { space, type } from '../theme';
import { Empty, Glass, Screen } from '../ui';
import { AccountButton } from './Account';

/**
 * Create, which comes in a next build. Said plainly instead of showing a screen that does nothing.
 */
export function CreateSoon() {
  return (
    <Screen title="Create" right={<AccountButton />}>
      <Empty title="Create is coming" body="Pictures and designs, quick video edits from your phone’s clips, and AI video — with the same credits as your PC." />
      <View style={{ gap: space.md }}>
        {['Pictures and designs', 'Quick video edit', 'AI video'].map((t) => (
          <Glass key={t} style={{ opacity: 0.55 }}>
            <Text style={type.title}>{t}</Text>
            <Text style={type.small}>Coming soon</Text>
          </Glass>
        ))}
      </View>
    </Screen>
  );
}
