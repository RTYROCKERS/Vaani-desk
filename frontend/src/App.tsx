import { lazy, Suspense, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { RoleGuard } from "./components/auth/RoleGuard";

const WelcomePage = lazy(() => import("./pages/WelcomePage"));
const LoginPage = lazy(() => import("./pages/LoginPage"));
const RegisterPage = lazy(() => import("./pages/RegisterPage"));
const ForgotPage = lazy(() => import("./pages/ForgotPage"));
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

const guarded = (path: string, el: ReactNode) => <RoleGuard path={path}>{el}</RoleGuard>;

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
        {/* public — no login, ever (emergency help is never behind a login) */}
        <Route path="/" element={<WelcomePage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/forgot" element={<ForgotPage />} />
        <Route path="/kiosk" element={<KioskPage />} />
        <Route path="/call" element={<CallPage />} />
        <Route path="/web" element={<WebBookingPage />} />
        <Route path="/display" element={<DisplayPage />} />
        <Route path="/track" element={<TrackPage />} />
        <Route path="/track/:slug" element={<TrackPage />} />
        <Route path="/emergency" element={<EmergencyPage />} />
        <Route path="/emergency/case/:slug" element={<EmergencyCasePage />} />

        {/* one home per role */}
        <Route path="/home" element={guarded("/home", <PatientHomePage />)} />
        <Route path="/doctor" element={guarded("/doctor", <DoctorPage />)} />
        <Route path="/counter" element={guarded("/counter", <CounterPage />)} />
        <Route path="/pharmacy" element={guarded("/pharmacy", <PharmacyPage />)} />
        <Route path="/emergency-board" element={guarded("/emergency-board", <EmergencyBoardPage />)} />
        <Route path="/control" element={guarded("/control", <ControlCentrePage />)} />
        <Route path="/admin" element={guarded("/admin", <AdminPage />)} />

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
