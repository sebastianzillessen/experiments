import { styled } from "next-yak";
import { useCloud } from "../cloud/CloudContext";
import { colors } from "../theme.yak";

type Tone = "ok" | "syncing" | "error" | "offline";

const Wrap = styled.div<{ $tone: Tone }>`
  position: fixed;
  right: 14px;
  /* Default: über der mobilen Bottom-Nav + Safe-Area */
  bottom: calc(72px + env(safe-area-inset-bottom, 0px));
  background: ${({ $tone }) => {
    switch ($tone) {
      case "ok": return colors.successSoft;
      case "syncing": return colors.primarySoft;
      case "offline": return colors.surface2;
      case "error": return colors.dangerSoft;
    }
  }};
  color: ${({ $tone }) => {
    switch ($tone) {
      case "ok": return colors.success;
      case "syncing": return colors.primary;
      case "offline": return colors.ink3;
      case "error": return colors.danger;
    }
  }};
  font-size: 11px;
  font-weight: 600;
  padding: 6px 10px;
  border-radius: 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  z-index: 50;
  pointer-events: none;
  max-width: calc(100% - 28px);
  @media (min-width: 601px) {
    bottom: 14px;
  }
  &::before {
    content: "";
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
    animation: ${({ $tone }) => ($tone === "syncing" ? "pulse 1.2s ease-in-out infinite" : "none")};
  }
  @keyframes pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.35; }
  }
  /* Auf Ausdrucken (z.B. der Packliste-Druckansicht) nie mitdrucken. */
  @media print {
    display: none !important;
  }
`;

export function SyncIndicator() {
  const cloud = useCloud();
  const { status, error } = cloud.sync;

  let tone: Tone;
  let text: string;
  if (!cloud.enabled) {
    tone = "ok";
    text = "Lokal gespeichert";
  } else if (status === "offline") {
    tone = "offline";
    text = "Offline · Änderungen werden später gesendet";
  } else if (status === "syncing") {
    tone = "syncing";
    text = "Synchronisiere …";
  } else if (status === "error") {
    tone = "error";
    text = `Sync-Fehler · ${error ?? "unbekannt"}`;
  } else {
    tone = "ok";
    text = "Synchronisiert";
  }

  return <Wrap $tone={tone}>{text}</Wrap>;
}
