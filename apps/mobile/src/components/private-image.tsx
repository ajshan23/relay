import { Image, type ImageProps } from "expo-image";
import { useEffect, useState } from "react";
import { authClient } from "@/lib/auth";
import { SERVER_URL } from "@/lib/server";

/** A customer's photo: Relay only shows it to people who may see the chat, so the session goes along. */
export function PrivateImage({ path, ...props }: Omit<ImageProps, "source"> & { path: string }) {
  const [cookie, setCookie] = useState<string | null>(null);
  useEffect(() => {
    void authClient.getCookie().then(setCookie);
  }, []);
  return (
    <Image
      {...props}
      source={
        cookie === null ? null : { uri: `${SERVER_URL}${path}`, headers: cookie ? { cookie } : undefined }
      }
    />
  );
}
