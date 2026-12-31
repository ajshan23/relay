import Svg, { Path } from "react-native-svg";
import { useColors } from "@/lib/theme";

/** The product mark, with the same shapes as brand/relay-logo.svg. */
export function RelayMark({ size = 40 }: { size?: number }) {
  const { primary } = useColors();
  return (
    <Svg width={size} height={size} viewBox="180 180 664 664" accessible={false}>
      <Path d="M292 592L532 352" stroke={primary} strokeWidth={190} strokeLinecap="round" />
      <Path
        d="M492 672L732 432"
        stroke={primary}
        strokeOpacity={0.5}
        strokeWidth={190}
        strokeLinecap="round"
      />
    </Svg>
  );
}
