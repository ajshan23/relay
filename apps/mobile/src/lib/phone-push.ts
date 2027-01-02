import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { hasLine } from "./line";

/*
 * The phone's side of notifications: permission, this phone's address, sounds and buttons, and what was pressed.
 * What a person chose is in push.ts. (phone-push.web.ts stands in for it in `pnpm preview`.)
 */

export type Permission = "granted" | "ask" | "denied";
/** A notification that was pressed, or answered from outside the app. */
export type Pressed = { key: string; chatId: string | null; reply: string | null };

const REPLY = "reply";

let chatOnScreen: string | null = null;

// While Relay is open: a banner, except for the chat that's on screen already.
Notifications.setNotificationHandler({
  handleNotification: async ({ request }) => {
    const data = request.content.data;
    // A call rings on Relay's own screen while it's open (calls-layer.tsx).
    const here = (!!chatOnScreen && data?.conversationId === chatOnScreen) || (!!data?.ringing && hasLine());
    return { shouldShowBanner: !here, shouldShowList: !here, shouldPlaySound: !here, shouldSetBadge: true };
  },
});

export async function permission(): Promise<Permission> {
  const p = await Notifications.getPermissionsAsync();
  if (p.granted || p.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL) return "granted";
  return p.canAskAgain ? "ask" : "denied";
}

export async function askPermission(): Promise<Permission> {
  // Android shows its question only once there's a channel to ask about.
  await prepare();
  await Notifications.requestPermissionsAsync({
    ios: { allowAlert: true, allowBadge: true, allowSound: true },
  });
  return permission();
}

/** Android's channels (messages, calls that ring, and for quiet hours), and the Reply button on both kinds of phone. */
export async function prepare() {
  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync("messages", {
      name: "Messages",
      importance: Notifications.AndroidImportance.HIGH,
    });
    await Notifications.setNotificationChannelAsync("calls", {
      name: "Voice calls",
      importance: Notifications.AndroidImportance.MAX,
      sound: "ring.wav",
      vibrationPattern: [0, 700, 1800, 700, 1800, 700],
    });
    await Notifications.setNotificationChannelAsync("quiet", {
      name: "Quiet hours",
      importance: Notifications.AndroidImportance.LOW,
    });
  }
  await Notifications.setNotificationCategoryAsync(REPLY, [
    {
      identifier: REPLY,
      buttonTitle: "Reply",
      textInput: { submitButtonTitle: "Send", placeholder: "Message" },
      // Opens Relay, which sends it. Without that, an iPhone with Relay closed drops the words silently.
      options: { opensAppToForeground: true },
    },
  ]);
}

/** Why this copy of the app can't get notifications, in words for the person. */
export class PushUnavailable extends Error {}

/** Where this phone gets its notifications. */
export async function phoneAddress(): Promise<string> {
  const projectId: unknown = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  if (typeof projectId !== "string" || !projectId)
    throw new PushUnavailable("This copy of the app isn't set up for notifications yet.");
  await prepare();
  return (await Notifications.getExpoPushTokenAsync({ projectId })).data;
}

/** One from this phone itself, for looking around with sample data. */
export async function showSample() {
  await prepare();
  await Notifications.scheduleNotificationAsync({
    content: {
      title: "Priya Menon",
      body: "Or should I just wait until tomorrow?",
      data: { conversationId: "c_priya" },
      categoryIdentifier: REPLY,
      sound: true,
    },
    // Time to go to the home screen and see it come.
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
      seconds: 5,
      channelId: "messages",
    },
  });
}

/** Called for every notification pressed, also the one that started the app. */
export function onPressed(listener: (pressed: Pressed) => void): () => void {
  const tell = (r: Notifications.NotificationResponse) => {
    const { identifier, content } = r.notification.request;
    const chatId = content.data?.conversationId;
    listener({
      key: `${identifier}:${r.actionIdentifier}`,
      chatId: typeof chatId === "string" ? chatId : null,
      reply: r.actionIdentifier === REPLY ? (r.userText?.trim() ?? null) : null,
    });
    Notifications.clearLastNotificationResponse();
  };
  const first = Notifications.getLastNotificationResponse();
  if (first) tell(first);
  const sub = Notifications.addNotificationResponseReceivedListener(tell);
  return () => sub.remove();
}

/** The chat on screen: its notifications go away, and new ones for it don't show. */
export function lookingAt(chatId: string | null) {
  chatOnScreen = chatId;
  if (chatId) takeAway("conversationId", chatId);
}

/** Answered on this phone: "is calling" goes away. */
export const forgetCall = (callId: string) => takeAway("callId", callId);

const takeAway = (key: "conversationId" | "callId", value: string) =>
  void Notifications.getPresentedNotificationsAsync()
    .then((all) =>
      Promise.all(
        all
          .filter((n) => n.request.content.data?.[key] === value)
          .map((n) => Notifications.dismissNotificationAsync(n.request.identifier)),
      ),
    )
    .catch(() => undefined);

export const setBadge = (unread: number) =>
  void Notifications.setBadgeCountAsync(unread).catch(() => undefined);

/** Signed out: this phone hears nothing more, even when Relay couldn't be told. */
export async function stopPhone() {
  await Promise.allSettled([
    Notifications.unregisterForNotificationsAsync(),
    Notifications.dismissAllNotificationsAsync(),
    Notifications.setBadgeCountAsync(0),
  ]);
}
