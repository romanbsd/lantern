import { DefaultTemplate } from "@payloadcms/next/templates";
import type { AdminViewServerProps } from "payload";
import { AgentDetailContent } from "./AgentDetailContent";

export async function AgentDetailView(props: AdminViewServerProps) {
  return (
    <DefaultTemplate
      i18n={props.i18n}
      payload={props.payload}
      viewType="default"
      visibleEntities={
        props.visibleEntities ?? props.initPageResult.visibleEntities
      }
    >
      <AgentDetailContent />
    </DefaultTemplate>
  );
}
