import { LinearGradient } from "expo-linear-gradient";
import { fade } from "@/lib/theme";

/** Lets what scrolls melt into the page near an edge, so words on floating glass stay easy to read. */
export function EdgeFade({
  edge,
  size,
  color,
}: {
  edge: "top" | "bottom";
  size: number;
  /** What's behind: the colour to melt into. */
  color: string;
}) {
  const stops = [fade(color, 0.94), fade(color, 0.7), fade(color, 0)] as const;
  return (
    <LinearGradient
      pointerEvents="none"
      colors={edge === "top" ? stops : [stops[2], stops[1], stops[0]]}
      locations={edge === "top" ? [0, 0.55, 1] : [0, 0.45, 1]}
      style={{ position: "absolute", left: 0, right: 0, height: size, [edge]: 0 }}
    />
  );
}
