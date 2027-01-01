import { useQuery } from "@tanstack/react-query";
import { Image, type ImageProps } from "expo-image";
import { fileAddress } from "@/lib/files";
import { SERVER_URL } from "@/lib/server";

/** A customer's photo: Relay only shows it to people who may see the chat. */
export function PrivateImage({ path, ...props }: Omit<ImageProps, "source"> & { path: string }) {
  const { data: address, isError } = useQuery({
    queryKey: ["file", path],
    queryFn: () => fileAddress(path),
    // The storage provider's links work for five minutes.
    staleTime: 4 * 60_000,
    gcTime: 4 * 60_000,
  });
  // Kept by its path: the link is another one each time, the picture isn't. Without a connection there's no link,
  // but a picture that was seen before is still on the phone.
  const source = address ?? (isError ? { uri: `${SERVER_URL}${path}` } : null);
  return <Image {...props} source={source && { ...source, cacheKey: path }} />;
}
