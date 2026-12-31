import { useQuery } from "@tanstack/react-query";
import { Image, type ImageProps } from "expo-image";
import { fileAddress } from "@/lib/files";

/** A customer's photo: Relay only shows it to people who may see the chat. */
export function PrivateImage({ path, ...props }: Omit<ImageProps, "source"> & { path: string }) {
  const address = useQuery({
    queryKey: ["file", path],
    queryFn: () => fileAddress(path),
    // The storage provider's links work for five minutes.
    staleTime: 4 * 60_000,
    gcTime: 4 * 60_000,
  }).data;
  // Kept by its path: the link is another one each time, the picture isn't.
  return <Image {...props} source={address ? { ...address, cacheKey: path } : null} />;
}
