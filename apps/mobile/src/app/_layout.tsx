import { Inter_400Regular } from "@expo-google-fonts/inter/400Regular";
import { Inter_400Regular_Italic } from "@expo-google-fonts/inter/400Regular_Italic";
import { Inter_500Medium } from "@expo-google-fonts/inter/500Medium";
import { Inter_600SemiBold } from "@expo-google-fonts/inter/600SemiBold";
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useFonts } from "expo-font";
import { Image } from "expo-image";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { useEffect, useMemo, useState } from "react";
import { AppState, Platform } from "react-native";
import { ApiError } from "@/lib/api";
import { authClient, useSession } from "@/lib/auth";
import { useDemo } from "@/lib/demo";
import { forgetDrafts } from "@/lib/drafts";
import { forgetFiles } from "@/lib/files";
import { useKeptInbox } from "@/lib/offline";
import { useColors, useIsDark } from "@/lib/theme";
import { forgetTranslating } from "@/lib/translate";
import { stopVoice } from "@/lib/voice-player";

void SplashScreen.preventAutoHideAsync();

// "always": try, and say so when it fails. Otherwise a reply written without a signal is held back without a
// word and goes out whenever the signal returns, maybe hours later. (Back online, live.tsx refreshes.)
const queryClient = new QueryClient({
  defaultOptions: {
    mutations: { networkMode: "always" },
    queries: {
      networkMode: "always",
      staleTime: 15_000,
      // Asking again won't change a "no" from the server, only a failure on the way or on our side.
      retry: (count, err) => count < 2 && !(err instanceof ApiError && err.status < 500),
    },
  },
});

/** Whether a session is kept on this phone; null while looking. */
function useKeptSession() {
  const [kept, setKept] = useState<boolean | null>(null);
  useEffect(() => {
    // A browser (pnpm preview) keeps it out of our sight, so there only Relay knows.
    if (Platform.OS === "web") return;
    authClient
      .getCookie()
      .then((cookie) => setKept(!!cookie))
      .catch(() => setKept(false));
  }, []);
  return kept;
}

export default function RootLayout() {
  const colors = useColors();
  const isDark = useIsDark();
  // The system's own bars and glass take their light or dark from this.
  const theme = useMemo(() => {
    const base = isDark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        primary: colors.primary,
        background: colors.background,
        card: colors.background,
        text: colors.foreground,
        border: colors.border,
      },
    };
  }, [isDark, colors]);
  const session = useSession();
  const kept = useKeptSession();
  const [fontsLoaded, fontsFailed] = useFonts({
    Inter_400Regular,
    Inter_400Regular_Italic,
    Inter_500Medium,
    Inter_600SemiBold,
  });
  const demo = useDemo();
  const userId = demo ? "demo" : session.data?.user.id;

  // The logo stays until we know which screen to show. With no session kept here that's at once; otherwise
  // the last known one opens the app right away and Relay is asked in the background if it still counts.
  // With what was kept of the chats, so the first screen is there without a signal too.
  // (The sample business comes with the app: nothing of it to keep.)
  const inbox = useKeptInbox(queryClient, demo ? undefined : userId);
  const ready = (fontsLoaded || !!fontsFailed) && inbox && (!!userId || kept === false || !session.isPending);
  useEffect(() => {
    if (ready) SplashScreen.hide();
  }, [ready]);

  // Coming back to the app refreshes what's on screen.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => focusManager.setFocused(state === "active"));
    return () => sub.remove();
  }, []);

  // Behind the screens too, so turning the phone or opening the keyboard never flashes white in dark mode.
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(colors.background);
  }, [colors.background]);

  // Nothing of one person's is left for the next one who signs in on this phone.
  useEffect(
    () => () => {
      queryClient.clear();
      forgetDrafts();
      // Only after somebody: at the start there was nobody yet, and their choice is still wanted.
      if (userId) forgetTranslating();
      forgetFiles();
      stopVoice();
      void Image.clearMemoryCache();
      void Image.clearDiskCache();
    },
    [userId],
  );

  if (!ready) return null;
  return (
    <QueryClientProvider client={queryClient}>
      <StatusBar style="auto" />
      <ThemeProvider value={theme}>
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }}>
          <Stack.Protected guard={!!userId}>
            <Stack.Screen name="(app)" />
          </Stack.Protected>
          <Stack.Protected guard={!userId}>
            <Stack.Screen name="sign-in" options={{ animation: "fade" }} />
          </Stack.Protected>
        </Stack>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
