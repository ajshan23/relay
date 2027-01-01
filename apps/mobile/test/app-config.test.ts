import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { it } from "node:test";

/*
 * What the phone will ask for, as the finished app has it. Plugins change each other's permissions (one of them
 * can take the microphone away again), and an iPhone closes an app that asks without saying why.
 */
it("asks for what it uses, says why, and for nothing else", () => {
  const out = execFileSync("npx", ["expo", "config", "--type", "introspect", "--json"], {
    encoding: "utf8",
    env: { ...process.env, EXPO_OFFLINE: "1", CI: "1" },
    maxBuffer: 20_000_000,
  });
  const { ios, android } = JSON.parse(out.slice(out.indexOf("{")))._internal.modResults;
  const plist = ios.infoPlist as Record<string, unknown>;
  assert.deepEqual(
    Object.keys(plist)
      .filter((k) => k.endsWith("UsageDescription"))
      .sort(),
    [
      "NSCameraUsageDescription",
      "NSContactsUsageDescription",
      // Without it an iPhone asks for the code instead of the face.
      "NSFaceIDUsageDescription",
      "NSLocationWhenInUseUsageDescription",
      "NSMicrophoneUsageDescription",
      "NSPhotoLibraryUsageDescription",
    ],
  );
  for (const [k, v] of Object.entries(plist))
    if (k.endsWith("UsageDescription")) assert.match(String(v), /^Relay needs/);
  // A call goes on when the phone is locked. Apple refuses apps that say more than they do.
  // remote-notification keeps the widget right when a message comes in; expo-task-manager, which does that, adds fetch.
  assert.deepEqual([...(plist.UIBackgroundModes as string[])].sort(), [
    "audio",
    "fetch",
    "remote-notification",
  ]);

  const asked = (android.manifest.manifest["uses-permission"] as { $: Record<string, string> }[]).map(
    (p) => p.$,
  );
  const gone = asked.filter((p) => p["tools:node"] === "remove").map((p) => p["android:name"]);
  const wanted = asked.filter((p) => p["tools:node"] !== "remove").map((p) => p["android:name"]);
  assert.ok(wanted.includes("android.permission.RECORD_AUDIO"));
  assert.ok(!gone.includes("android.permission.RECORD_AUDIO"));
  assert.ok(gone.includes("android.permission.SYSTEM_ALERT_WINDOW"));
  assert.ok(wanted.includes("android.permission.READ_CONTACTS"));
  assert.ok(!wanted.some((p) => p?.includes("BACKGROUND_LOCATION")), "only where they are when they say so");
  assert.ok(gone.includes("android.permission.WRITE_CONTACTS"), "Relay never changes the phone's contacts");
  assert.ok(!wanted.some((p) => p?.includes("FOREGROUND_SERVICE")), "Google asks for a video about these");
});
