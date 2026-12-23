import { Outfit_400Regular } from '@expo-google-fonts/outfit/400Regular';
import { Outfit_500Medium } from '@expo-google-fonts/outfit/500Medium';
import { Outfit_600SemiBold } from '@expo-google-fonts/outfit/600SemiBold';
import { Outfit_700Bold } from '@expo-google-fonts/outfit/700Bold';
import { Ionicons } from '@expo/vector-icons';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { DarkTheme, NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { BlurView } from 'expo-blur';
import { useFonts } from 'expo-font';
import * as Notifications from 'expo-notifications';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { pendingApprovals } from './src/lib/remoteState';
import { KeoProvider, useKeo } from './src/keo';
import { linkOf, setUpPush } from './src/push';
import { MyPC } from './src/screens/MyPC';
import { NeedsYou } from './src/screens/NeedsYou';
import { SignIn } from './src/screens/SignIn';
import { Call } from './src/screens/Call';
import { Chat } from './src/screens/Chat';
import { Create } from './src/screens/Create';
import { ShareTo } from './src/screens/ShareTo';
import { color, font } from './src/theme';
import { CrashScreen, KeoBoundary, takeLastCrash, watchCrashes } from './src/Crash';
import { Intro } from './src/Intro';

void SplashScreen.preventAutoHideAsync().catch(() => undefined);
watchCrashes();

type Tabs = { Chat: undefined; Call: undefined; Create: undefined; 'My PC': undefined; 'Needs you': undefined };
const Tab = createBottomTabNavigator<Tabs>();
const nav = createNavigationContainerRef<Tabs>();

const ICONS: Record<keyof Tabs, [keyof typeof Ionicons.glyphMap, keyof typeof Ionicons.glyphMap]> = {
  Chat: ['chatbubble-ellipses', 'chatbubble-ellipses-outline'],
  Call: ['call', 'call-outline'],
  Create: ['sparkles', 'sparkles-outline'],
  'My PC': ['desktop', 'desktop-outline'],
  'Needs you': ['notifications', 'notifications-outline'],
};

export default function App() {
  const [loaded, error] = useFonts({ Outfit_400Regular, Outfit_500Medium, Outfit_600SemiBold, Outfit_700Bold });
  if (!loaded && !error) return null;
  return (
    <SafeAreaProvider>
      <KeoBoundary>
        <KeoProvider>
          <StatusBar style="light" />
          <Root />
        </KeoProvider>
      </KeoBoundary>
    </SafeAreaProvider>
  );
}

function Root() {
  const { ready, session, remote, client } = useKeo();
  // The opening animation plays once per launch, then the app rises in behind it.
  const [intro, setIntro] = useState(true);
  const rise = useRef(new Animated.Value(0)).current;
  const reveal = useCallback(() => Animated.timing(rise, { toValue: 1, duration: 480, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start(), [rise]);
  const done = useCallback(() => setIntro(false), []);
  // Keo closed by itself last time: say so once, with the choice to send the report.
  const [last, setLast] = useState(takeLastCrash);

  useEffect(() => {
    if (ready) void SplashScreen.hideAsync().catch(() => undefined);
  }, [ready]);

  // Once connected and signed in: notifications on (asked once), and a tapped one opens its tab.
  useEffect(() => {
    if (session && remote.connected) void setUpPush(client);
  }, [session, remote.connected, client]);
  useEffect(() => {
    const open = (link: string | null) => {
      if (!link || !nav.isReady()) return;
      if (link.startsWith('keo://approval/')) nav.navigate('Needs you');
      else if (link.startsWith('keo://task/') || link.startsWith('keo://command/')) nav.navigate('My PC');
    };
    void Notifications.getLastNotificationResponseAsync().then((r) => open(linkOf(r)));
    const sub = Notifications.addNotificationResponseReceivedListener((r) => open(linkOf(r)));
    return () => sub.remove();
  }, []);

  if (!ready) return <View style={{ flex: 1, backgroundColor: color.bg }} />;
  return (
    <View style={{ flex: 1, backgroundColor: color.bg }}>
      <Animated.View style={{ flex: 1, opacity: rise, transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [28, 0] }) }] }}>{session ? <Tabs /> : <SignIn />}</Animated.View>
      {session && !intro && !last && <ShareTo go={(tab) => nav.isReady() && nav.navigate(tab)} />}
      {last && !intro && <CrashScreen crash={last} before onContinue={() => setLast(null)} />}
      {intro && <Intro onReveal={reveal} onDone={done} />}
    </View>
  );
}

function Tabs() {
  const { remote } = useKeo();
  const waiting = pendingApprovals(remote.snapshot).length;
  return (
    <NavigationContainer ref={nav} theme={{ ...DarkTheme, colors: { ...DarkTheme.colors, background: color.bg, card: color.bg, border: color.hair } }}>
      <Tab.Navigator
        initialRouteName={waiting ? 'Needs you' : 'Chat'}
        screenOptions={({ route }) => ({
          headerShown: false,
          tabBarActiveTintColor: color.text,
          tabBarInactiveTintColor: color.text3,
          tabBarLabelStyle: { fontFamily: font.medium, fontSize: 11 },
          tabBarStyle: { borderTopColor: color.hair, backgroundColor: 'rgba(5,5,6,0.92)' },
          tabBarBackground: () => <BlurView tint="dark" intensity={40} style={StyleSheet.absoluteFill} />,
          tabBarIcon: ({ focused, color: c, size }) => <Ionicons name={ICONS[route.name][focused ? 0 : 1]} size={size - 2} color={c} />,
        })}
      >
        <Tab.Screen name="Chat" component={Chat} />
        <Tab.Screen name="Call" component={Call} />
        <Tab.Screen name="Create" component={Create} />
        <Tab.Screen name="My PC" component={MyPC} />
        <Tab.Screen name="Needs you" component={NeedsYou} options={{ tabBarBadge: waiting || undefined, tabBarBadgeStyle: { backgroundColor: '#ffffff', color: color.onChrome, fontFamily: font.semibold } }} />
      </Tab.Navigator>
    </NavigationContainer>
  );
}
