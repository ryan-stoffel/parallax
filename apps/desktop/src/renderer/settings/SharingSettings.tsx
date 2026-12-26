import { t } from "i18next";
import { useState } from "react";

import { SetupCodeDialog } from "../ConnectWizard";
import { localId, useConnect, useHosts } from "../hosts";
import { ThisComputerHeading, ThisComputerNotices, VersionRow } from "./ConnectSettings";
import {
  ConnectCard,
  DevicesWithAccess,
  NetworkAccess,
  SshCard,
  useAccountSignIn,
  useLocalAccess,
} from "./LanSettings";
import { PreviewTunnel } from "./PreviewTunnel";
import { PageTitle } from "./parts";

/** Incoming connections and permissions on this computer. Computers manages outgoing connections. */
export function SharingSettings({
  onSection,
}: {
  onSection?: (section: "parallaxConnect" | "schedules") => void;
}) {
  const hosts = useHosts();
  const connect = useConnect();
  const account = useAccountSignIn();
  const access = useLocalAccess();
  const [showingCode, setShowingCode] = useState(false);
  const here = hosts.find((h) => h.id === localId)!;

  return (
    <>
      <PageTitle title={t("Sharing & access")}>
        {t("How your other devices reach this computer, and which ones can.")}
      </PageTitle>
      <ThisComputerHeading host={here} connect={connect} />
      <ThisComputerNotices />
      <NetworkAccess access={access} connect={connect} />
      <DevicesWithAccess access={access} />
      <ConnectCard
        access={access}
        signedOut={account.signedOut}
        signingIn={account.signingIn}
        onSignIn={account.onSignIn}
        onSection={onSection}
        {...(account.signedIn && { onShowCode: () => setShowingCode(true) })}
      />
      {!window.parallax.web && (
        <PreviewTunnel
          hosts={hosts}
          sessions={access.status?.sessions ?? []}
          published={!!access.on && !!access.relay}
        />
      )}
      <SshCard />
      <VersionRow />
      {showingCode && (
        <SetupCodeDialog
          name={here.name}
          onReady={access.reload}
          onClose={() => setShowingCode(false)}
        />
      )}
    </>
  );
}
