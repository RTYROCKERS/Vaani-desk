import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";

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
const EmergencyBoardPage = lazy(() => import("./pages/EmergencyBoardPage"));

function LegacyHtmlRedirect({ target }: { target: string }) {
  const { search } = useLocation();
  return <Navigate to={`${target}${search}`} replace />;
}

export default function App() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#1b2028] text-sm text-[#98a4b3]">
          Loading…
        </div>
      }
    >
      <Routes>
        <Route path="/" element={<ControlCentrePage />} />
        <Route path="/kiosk" element={<KioskPage />} />
        <Route path="/call" element={<CallPage />} />
        <Route path="/web" element={<WebBookingPage />} />
        <Route path="/counter" element={<CounterPage />} />
        <Route path="/doctor" element={<DoctorPage />} />
        <Route path="/pharmacy" element={<PharmacyPage />} />
        <Route path="/emergency" element={<EmergencyPage />} />
        <Route path="/emergency-board" element={<EmergencyBoardPage />} />
        <Route path="/display" element={<DisplayPage />} />
        <Route path="/admin" element={<AdminPage />} />
        <Route path="/track" element={<TrackPage />} />
        <Route path="/track/:slug" element={<TrackPage />} />

        {/* GitHub Pages / legacy .html compatibility */}
        <Route path="/index.html" element={<LegacyHtmlRedirect target="/" />} />
        <Route path="/kiosk.html" element={<LegacyHtmlRedirect target="/kiosk" />} />
        <Route path="/call.html" element={<LegacyHtmlRedirect target="/call" />} />
        <Route path="/web.html" element={<LegacyHtmlRedirect target="/web" />} />
        <Route path="/counter.html" element={<LegacyHtmlRedirect target="/counter" />} />
        <Route path="/doctor.html" element={<LegacyHtmlRedirect target="/doctor" />} />
        <Route path="/pharmacy.html" element={<LegacyHtmlRedirect target="/pharmacy" />} />
        <Route path="/emergency.html" element={<LegacyHtmlRedirect target="/emergency" />} />
        <Route path="/emergency-board.html" element={<LegacyHtmlRedirect target="/emergency-board" />} />
        <Route path="/display.html" element={<LegacyHtmlRedirect target="/display" />} />
        <Route path="/admin.html" element={<LegacyHtmlRedirect target="/admin" />} />
        <Route path="/track.html" element={<TrackPage />} />

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
