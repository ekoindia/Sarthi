import React, { createContext, useContext } from "react";
import type { PlansViewerContext } from "./types";

const DEFAULT_VIEWER: PlansViewerContext = {
  role: "operator",
  actorName: "Platform Operator",
};

const ViewerContext = createContext<PlansViewerContext>(DEFAULT_VIEWER);

export function PlansViewerProvider({
  value,
  children,
}: {
  value: PlansViewerContext;
  children: React.ReactNode;
}) {
  return <ViewerContext.Provider value={value}>{children}</ViewerContext.Provider>;
}

export function usePlansViewer(): PlansViewerContext {
  return useContext(ViewerContext);
}
