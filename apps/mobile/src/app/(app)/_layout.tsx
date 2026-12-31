import { Stack } from "expo-router";
import { BranchProvider } from "@/lib/me";
import { useColors } from "@/lib/theme";

/** Everything behind sign-in. */
export default function AppLayout() {
  const colors = useColors();
  return (
    <BranchProvider>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }} />
    </BranchProvider>
  );
}
