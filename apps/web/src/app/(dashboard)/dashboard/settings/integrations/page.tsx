"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { PageHeading } from "../page-heading";
import { DestinationsSection } from "./destinations-section";
import { ApiKeysSection } from "./api-keys-section";
import { ConnectCard } from "./connect-card";
import { ConnectedAppsSection } from "./connected-apps-section";

export default function IntegrationsPage(): React.ReactElement {
  const [oauthEnabled, setOauthEnabled] = useState<boolean>(false);

  useEffect(() => {
    apiFetch<{ mcpOAuthEnabled?: boolean }>("/health/config")
      .then((cfg) => setOauthEnabled(Boolean(cfg.mcpOAuthEnabled)))
      .catch((err: unknown) => console.error(err));
  }, []);

  return (
    <div>
      <PageHeading title="Integrations" intro="Connect Atrium to the other tools you use." />
      <div className="space-y-8">
        <DestinationsSection />
        <ConnectCard oauthEnabled={oauthEnabled} />
        {oauthEnabled && <ConnectedAppsSection />}
        <ApiKeysSection />
      </div>
    </div>
  );
}
