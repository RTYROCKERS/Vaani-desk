import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";

const PatientHomePage = lazy(() => import("./pages/PatientHomePage"));
const ControlCentrePage = lazy(() => import("./pages/ControlCentrePage"));
const KioskPage = lazy(() => import("./pages/KioskPage"));
const CallPage = lazy(() => import("./pages/CallPage"));
const WebBookingPage = lazy(() => import("./pages/WebBookingPage"));
const CounterPage = lazy(() => import("./pages/CounterPage"));
const DoctorPage = lazy(() => import("./pages/DoctorPage"));
const DisplayPage = lazy(() => import("./pages/DisplayPage"));
const TrackPage = lazy(() => import("./pages/TrackPage"));
const AdminPage = lazy(() => import("./pages/AdminPage"));
const PharmacyPage = lazy(() => import("./pages/PharmacyPage"));
const EmergencyPage = lazy(() => import("./pages/EmergencyPage"));
const EmergencyCasePage = lazy(() => import("./pages/EmergencyCasePage"));
const EmergencyBoardPage = lazy(() => import("./pages/EmergencyBoardPage"));

function LegacyHtmlRedirect({ target }: { target: string }) {
  const { search } = useLocation();
  return <Navigate to={`${target}${search}`} replace />;
}

export default function App() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-(--c-0f1318) text-sm text-(--c-98a4b3)">
          …
        </div>
      }
    >
      <Routes>
        {/* All screens open directly — no role-based login */}
        <Route path="/" element={<ControlCentrePage />} />
        <Route path="/control" element={<ControlCentrePage />} />
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route path="/register" element={<Navigate to="/" replace />} />
        <Route path="/forgot" element={<Navigate to="/" replace />} />
        <Route path="/kiosk" element={<KioskPage />} />
        <Route path="/call" element={<CallPage />} />
        <Route path="/web" element={<WebBookingPage />} />
        <Route path="/display" element={<DisplayPage />} />
        <Route path="/track" element={<TrackPage />} />
        <Route path="/track/:slug" element={<TrackPage />} />
        <Route path="/emergency" element={<EmergencyPage />} />
        <Route path="/emergency/case/:slug" element={<EmergencyCasePage />} />
        <Route path="/home" element={<PatientHomePage />} />
        <Route path="/doctor" element={<DoctorPage />} />
        <Route path="/counter" element={<CounterPage />} />
        <Route path="/pharmacy" element={<PharmacyPage />} />
        <Route path="/emergency-board" element={<EmergencyBoardPage />} />
        <Route path="/admin" element={<AdminPage />} />

        {/* GitHub Pages / legacy .html compatibility */}
        <Route path="/index.html" element={<LegacyHtmlRedirect target="/" />} />
        <Route path="/kiosk.html" element={<LegacyHtmlRedirect target="/kiosk" />} />
        <Route path="/call.html" element={<LegacyHtmlRedirect target="/call" />} />
        <Route path="/web.html" element={<LegacyHtmlRedirect target="/web" />} />
        <Route path="/counter.html" element={<LegacyHtmlRedirect target="/counter" />} />
        <Route path="/doctor.html" element={<LegacyHtmlRedirect target="/doctor" />} />
        <Route path="/pharmacy.html" element={<LegacyHtmlRedirect target="/pharmacy" />} />
        <Route path="/display.html" element={<LegacyHtmlRedirect target="/display" />} />
        <Route path="/admin.html" element={<LegacyHtmlRedirect target="/admin" />} />
        <Route path="/track.html" element={<TrackPage />} />

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
