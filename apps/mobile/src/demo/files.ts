import { Asset } from "expo-asset";
import type { AssetName } from "./world";

/** The sample's photos, sounds and the invoice. Drawn and spoken by a computer: nobody real is in them. */
const files: Record<AssetName, number> = {
  xray: require("../../assets/demo/xray.jpg"),
  chipped: require("../../assets/demo/chipped.jpg"),
  clinic: require("../../assets/demo/clinic.jpg"),
  whitening: require("../../assets/demo/whitening.jpg"),
  brush: require("../../assets/demo/brush.jpg"),
  guard: require("../../assets/demo/guard.jpg"),
  kids: require("../../assets/demo/kids.jpg"),
  invoice: require("../../assets/demo/invoice.pdf"),
  voice: require("../../assets/demo/voice.m4a"),
  call: require("../../assets/demo/call.m4a"),
};

export async function assetUri(name: AssetName): Promise<string> {
  const asset = await Asset.fromModule(files[name]).downloadAsync();
  return asset.localUri ?? asset.uri;
}
