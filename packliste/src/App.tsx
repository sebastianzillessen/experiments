import { useEffect, useMemo } from "react";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import { AppShell } from "./components/AppShell";
import { SyncIndicator } from "./components/SyncIndicator";
import { ReminderRunner } from "./components/ReminderRunner";
import { ToastProvider, useToast } from "./components/ui/Toast";
import { DataProviderRoot, useDataProvider } from "./data/DataProviderContext";
import { useCurrentFamily } from "./hooks/useFamily";
import { useCloud } from "./cloud/CloudContext";
import { readOnly, ReadOnlyError } from "./cloud/readOnly";
import { AuthGate, LoginScreen } from "./auth/AuthGate";
import { CreateFamilyScreen, FamilySetup } from "./auth/CreateFamilyScreen";
import { TripsTab } from "./trips/TripsTab";
import { TripDetail } from "./trips/TripDetail";
import { TripPrint } from "./trips/TripPrint";
import { TemplateTab } from "./items/TemplateTab";
import { FamilyTab } from "./family/FamilyTab";
import { InfoTab } from "./info/InfoTab";

function Splash() {
  return <div style={{ padding: 40, textAlign: "center" }}>🧳 Packliste wird geladen …</div>;
}

export function App() {
  const cloud = useCloud();
  const provider = useDataProvider();
  const family = useCurrentFamily();
  const viewer = cloud.role === "viewer";
  const guarded = useMemo(() => (viewer ? readOnly(provider) : provider), [viewer, provider]);

  if (cloud.status === "loading") return <Splash />;
  if (cloud.status === "signedOut") return cloud.enabled ? <LoginScreen /> : <AuthGate />;
  if (!cloud.enabled) {
    if (!family) return <CreateFamilyScreen />;
  } else if (cloud.creating || !family || !cloud.families.some((f) => f.id === family.id)) {
    return <FamilySetup />;
  }

  return (
    <DataProviderRoot provider={guarded}>
      <ToastProvider>
        <ReadOnlyToast />
        <CloudNotice />
        <ReminderRunner />
        <HashRouter>
          <Routes>
            <Route path="/trip/:id" element={<TripDetail />} />
            <Route path="/trip/:id/print" element={<TripPrint />} />
            <Route element={<AppShell />}>
              <Route index element={<TripsTab />} />
              <Route path="/vorlage" element={<TemplateTab />} />
              <Route path="/familie" element={<FamilyTab />} />
              <Route path="/info" element={<InfoTab />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
          <SyncIndicator />
        </HashRouter>
      </ToastProvider>
    </DataProviderRoot>
  );
}

/** A viewer's blocked change surfaces as a toast instead of an error. */
function ReadOnlyToast() {
  const toast = useToast();
  useEffect(() => {
    function onError(e: ErrorEvent) {
      if (!(e.error instanceof ReadOnlyError)) return;
      e.preventDefault();
      toast.show({ message: "Nur ansehen: deine Rolle erlaubt keine Änderungen.", duration: 4000 });
    }
    window.addEventListener("error", onError);
    return () => window.removeEventListener("error", onError);
  }, [toast]);
  return null;
}

function CloudNotice() {
  const cloud = useCloud();
  const toast = useToast();
  useEffect(() => {
    if (!cloud.notice) return;
    toast.show({ message: cloud.notice, duration: 5000 });
    cloud.clearNotice();
  }, [cloud, toast]);
  return null;
}
