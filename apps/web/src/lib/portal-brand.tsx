"use client";

import { createContext, useContext } from "react";

/** The agency's name and logo, as the portal header shows them. */
export interface PortalBrand {
  orgName: string;
  logoSrc: string | null;
  hideLogo: boolean;
}

const PortalBrandContext: React.Context<PortalBrand> = createContext<PortalBrand>({
  orgName: "",
  logoSrc: null,
  hideLogo: false,
});

export function PortalBrandProvider({
  value,
  children,
}: {
  value: PortalBrand;
  children: React.ReactNode;
}): React.ReactElement {
  return <PortalBrandContext.Provider value={value}>{children}</PortalBrandContext.Provider>;
}

export function usePortalBrand(): PortalBrand {
  return useContext(PortalBrandContext);
}
