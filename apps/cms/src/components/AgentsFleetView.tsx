import { DefaultTemplate } from "@payloadcms/next/templates";
import type { AdminViewServerProps } from "payload";
import { AgentsFleetContent } from "./AgentsFleetContent";

export async function AgentsFleetView(props: AdminViewServerProps) {
  return (
    <DefaultTemplate
      i18n={props.i18n}
      payload={props.payload}
      viewType="default"
      visibleEntities={
        props.visibleEntities ?? props.initPageResult.visibleEntities
      }
    >
      <AgentsFleetContent />
    </DefaultTemplate>
  );
}
