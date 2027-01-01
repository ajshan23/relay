import { registerTaskAsync } from "expo-notifications";
import { defineTask } from "expo-task-manager";
import { Platform } from "react-native";
import { newsIn, withNews } from "./waiting";
import { inWidget, showInWidget } from "./widget";

/**
 * A message's notification also says how many wait. With Relay closed the iPhone wakes it for a moment, and this
 * brings the widget up to date. It may skip some when many come in; opening Relay always sets it right.
 */
const TASK = "relay-widget";

if (Platform.OS === "ios") {
  defineTask(TASK, async ({ data }) => {
    const news = newsIn(data);
    const was = news && (await inWidget());
    if (was) await showInWidget(withNews(was, news, Date.now()));
  });
  // Without notifications, or in Expo Go, there's nothing to wake it.
  registerTaskAsync(TASK).catch(() => undefined);
}
