import React, { useSyncExternalStore } from 'react';
import { amountsHidden, watchAmounts } from './lib/format';
import { Routes, Route, Navigate, Outlet, useLocation, useParams } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import { Button, ErrorNote } from './components/ui';
import AppShell from './components/AppShell';
import PortalShell from './components/PortalShell';
import LoginPage from './pages/auth/LoginPage';
import ChangePasswordPage from './pages/auth/ChangePasswordPage';
import LendingLayout from './pages/lending/LendingLayout';
import LendingDashboardPage from './pages/lending/LendingDashboardPage';
import BorrowersPage from './pages/lending/BorrowersPage';
import BorrowerDetailPage from './pages/lending/BorrowerDetailPage';
import ReportsPage from './pages/lending/ReportsPage';
import CalendarPage from './pages/CalendarPage';
import CollectPage from './pages/CollectPage';
import OverviewPage from './pages/overview/OverviewPage';
import AnalyticsPage from './pages/reports/AnalyticsPage';
import CategorySettingsPage from './pages/category/CategorySettingsPage';
import ManagePlacesPage from './pages/category/ManagePlacesPage';
import CategoryDashboardPage from './pages/category/CategoryDashboardPage';
import AgreementDetailPage from './pages/category/AgreementDetailPage';
import PayersPage from './pages/payers/PayersPage';
import PayerDetailPage from './pages/payers/PayerDetailPage';
import SettingsPage from './pages/settings/SettingsPage';
import PortalPage from './pages/portal/PortalPage';
import OwePage from './pages/owe/OwePage';
import CreditorPage from './pages/owe/CreditorPage';
import HistoryPage from './pages/settings/HistoryPage';
import ProfitPage from './pages/reports/ProfitPage';
import PrintPage from './pages/print/PrintPage';
import PayPage from './pages/PayPage';

const BorrowerRedirect = () => <Navigate to={`/lending/borrowers/${useParams().id}`} replace />;

// A new page for every person, so a slow answer for the one before can't land on this one.
const ById = ({ page: Page }) => <Page key={useParams().id} />;

// Gate: unauthenticated -> /login; flagged -> /change-password; PAYER vs owner split.
function Gate({ portal, bare }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) {
    return <div className="flex min-h-screen items-center justify-center font-bold text-muted">Loading…</div>;
  }
  if (!user && localStorage.getItem('token')) { // signed in, but the server did not answer
    return <div className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-4 p-6"><ErrorNote>Can't reach the server. You are still signed in.</ErrorNote><Button onClick={() => window.location.reload()}>Try again</Button></div>;
  }
  if (!user) return <Navigate to="/login" replace state={{ from: location }} />;
  if (user.mustChangePassword) return <Navigate to="/change-password" replace />;
  const isPayer = user.role === 'PAYER';
  if (!!portal !== isPayer) return <Navigate to={isPayer ? '/portal' : '/'} replace />;
  if (bare) return <Outlet />; // print pages: no menu around the paper
  return portal ? <PortalShell /> : <AppShell />;
}

export default function App() {
  useSyncExternalStore(watchAmounts, amountsHidden); // the eye button redraws every figure and keeps what is typed
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/change-password" element={<ChangePasswordPage />} />
      <Route path="/pay/:code" element={<PayPage />} />
      <Route element={<Gate bare />}>
        <Route path="/print/agreements/:id" element={<PrintPage kind="tenant" />} />
        <Route path="/print/agreements/:id/payments/:paymentId" element={<PrintPage kind="tenant" />} />
        <Route path="/print/borrowers/:id" element={<PrintPage kind="borrower" />} />
        <Route path="/print/borrowers/:id/payments/:paymentId" element={<PrintPage kind="borrower" />} />
      </Route>
      <Route path="/portal" element={<Gate portal />}>
        <Route index element={<PortalPage />} />
      </Route>
      <Route element={<Gate />}>
        <Route path="/" element={<OverviewPage />} />
        <Route path="/lending" element={<LendingLayout />}>
          <Route index element={<LendingDashboardPage />} />
          <Route path="borrowers" element={<BorrowersPage />} />
          <Route path="borrowers/:id" element={<ById page={BorrowerDetailPage} />} />
          <Route path="reports" element={<ReportsPage />} />
        </Route>
        <Route path="/borrowers" element={<Navigate to="/lending/borrowers" replace />} />
        <Route path="/borrowers/:id" element={<BorrowerRedirect />} />
        <Route path="/reports" element={<Navigate to="/lending/reports" replace />} />
        <Route path="/collect" element={<CollectPage />} />
        <Route path="/calendar" element={<CalendarPage />} />
        <Route path="/c/:categoryId" element={<CategoryDashboardPage />} />
        <Route path="/c/:categoryId/manage" element={<ManagePlacesPage />} />
        <Route path="/c/:categoryId/settings" element={<CategorySettingsPage />} />
        <Route path="/agreements/:id" element={<ById page={AgreementDetailPage} />} />
        <Route path="/owe" element={<OwePage />} />
        <Route path="/owe/:id" element={<ById page={CreditorPage} />} />
        <Route path="/payers" element={<PayersPage />} />
        <Route path="/payers/:id" element={<ById page={PayerDetailPage} />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/settings/history" element={<HistoryPage />} />
        <Route path="/profit" element={<ProfitPage />} />
        <Route path="/analytics" element={<AnalyticsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
