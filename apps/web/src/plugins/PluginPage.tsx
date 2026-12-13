import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { T } from "gt-react";
import type { ReactNode } from "react";

import { useNavigateToMainApp } from "../components/sidebar/mainAppLocation";
import { Button } from "../components/ui/button";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { isElectron } from "../env";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { PluginRenderBoundary } from "./PluginRenderBoundary";
import { pluginPageAtom, pluginPageKey } from "./pluginRegistry";

function PageUnavailable(props: { readonly reason: ReactNode }) {
  const navigateToMainApp = useNavigateToMainApp();
  return (
    <div className="space-y-3 p-6">
      <p className="text-muted-foreground text-sm">{props.reason}</p>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => void navigateToMainApp()}>
          <T>Back</T>
        </Button>
        <Button size="sm" variant="ghost" render={<Link to="/settings/plugins" />}>
          <T>Open Plugins settings</T>
        </Button>
      </div>
    </div>
  );
}

/** A plugin's page at `/plugins/<pluginId>/<name>`, beside the sidebar in place of the thread. */
export function PluginPage(props: { readonly pluginId: string; readonly name: string }) {
  const page = useAtomValue(pluginPageAtom(pluginPageKey(props.pluginId, props.name)));
  const title = page?.title ?? props.name;
  const Page = page?.component;
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <h1 className="truncate font-medium text-sm">{title}</h1>
      </WorkspacePageHeader>
      <div
        {...workspaceAreaProps("plugin-page", 1, title)}
        className="min-h-0 flex-1 overflow-auto"
      >
        {page !== undefined && Page !== undefined ? (
          <PluginRenderBoundary
            owner={page.owner}
            what={`Its page ${page.title}`}
            resetKeys={[page]}
            fallback={
              <PageUnavailable
                reason={<T>This page stopped with an error. Settings, Plugins shows why.</T>}
              />
            }
          >
            <Page />
          </PluginRenderBoundary>
        ) : (
          <PageUnavailable
            reason={<T>This page is not available. Its plugin may be off or still loading.</T>}
          />
        )}
      </div>
    </SidebarInset>
  );
}
