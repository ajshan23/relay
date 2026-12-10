"use client";

import { useSearchParams } from "next/navigation";
import { useFreshOnEachVisit } from "@/lib/fresh-visit";
import { TemplateEditor } from "./template-editor";

/** Fresh on every visit: not the template just saved (Next keeps visited pages alive). */
export function NewTemplate() {
  const from = useSearchParams().get("from");
  const visit = useFreshOnEachVisit();
  return <TemplateEditor key={`${from ?? "blank"}:${visit}`} id={null} fromKey={from} />;
}

/** Each visit starts from the saved template (its review may have moved on since). */
export function EditTemplate({ id }: { id: string }) {
  const visit = useFreshOnEachVisit();
  return <TemplateEditor key={`${id}:${visit}`} id={id} fromKey={null} />;
}
