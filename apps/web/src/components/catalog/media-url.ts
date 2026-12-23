/** Where a catalogue photo or video is; `preview` is the small version. */
export function mediaUrl(branchId: string, mediaId: string, preview = false) {
  return `/api/catalog/media/${mediaId}/file?branch=${branchId}${preview ? "&preview=1" : ""}`;
}
