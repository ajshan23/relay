import { useVideoPlayer, VideoView } from "expo-video";
import { X } from "lucide-react-native";
import { useEffect, useState } from "react";
import { ActivityIndicator, Modal, Pressable, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { errorText } from "@/lib/api";
import { localFile } from "@/lib/files";
import { Glass } from "./glass";
import { PrivateImage } from "./private-image";
import { Text } from "./text";

export type Shown = { kind: "photo" | "video"; path: string };

/** A photo or video over the whole screen. */
export function MediaViewer({ shown, onClose }: { shown: Shown | null; onClose: () => void }) {
  return (
    <Modal visible={!!shown} animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: "#000000" }}>
        {shown?.kind === "photo" ? (
          <PrivateImage
            path={shown.path}
            contentFit="contain"
            accessibilityLabel="Photo"
            style={{ flex: 1 }}
          />
        ) : shown ? (
          <Video path={shown.path} />
        ) : null}
        <SafeAreaView style={{ position: "absolute", top: 0, right: 16 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={shown?.kind === "video" ? "Close the video" : "Close the photo"}
            hitSlop={8}
            onPress={onClose}
            style={{ marginTop: 8 }}
          >
            <Glass
              radius={23}
              interactive
              style={{ width: 46, height: 46, alignItems: "center", justifyContent: "center" }}
            >
              <X size={22} color="#ffffff" />
            </Glass>
          </Pressable>
        </SafeAreaView>
      </View>
    </Modal>
  );
}

export function Video({ path }: { path: string }) {
  const [uri, setUri] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let here = true;
    localFile(path, "video.mp4").then(
      (u) => here && setUri(u),
      (err) => here && setError(errorText(err)),
    );
    return () => {
      here = false;
    };
  }, [path]);
  const player = useVideoPlayer(uri, (p) => p.play());
  if (error)
    return (
      <Text align="center" style={{ color: "#ffffff", margin: "auto", padding: 40 }}>
        {error}
      </Text>
    );
  if (!uri) return <ActivityIndicator color="#ffffff" style={{ flex: 1 }} />;
  return <VideoView player={player} nativeControls contentFit="contain" style={{ flex: 1 }} />;
}
