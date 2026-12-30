import { Center, Loader } from '@mantine/core';
import { useMedplum, useMedplumProfile } from '@medplum/react-hooks';
import { useState } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { AppLayout } from './AppLayout.tsx';
import { SUPER_ADMIN_PROJECT_NAME, type Credentials } from './auth.ts';
import { HomePage } from './pages/HomePage.tsx';
import { SetPasswordPage } from './pages/invite/SetPasswordPage.tsx';
import { MemberRoute } from './members/MemberRoute.tsx';
import { landingPath } from './members/MembersContext.tsx';
import { CareTeamPage } from './pages/care-team/CareTeamPage.tsx';
import { DocumentsPage } from './pages/documents/DocumentsPage.tsx';
import { LogsPage } from './pages/logs/LogsPage.tsx';
import { SummaryPage } from './pages/summary/SummaryPage.tsx';
import { ImportExportPage } from './pages/settings/ImportExportPage.tsx';
import { SettingsPage } from './pages/settings/SettingsPage.tsx';
import { UpdatesPage } from './pages/settings/UpdatesPage.tsx';
import { ReconnectPage } from './pages/ReconnectPage.tsx';
import { SetupPage } from './pages/SetupPage.tsx';
import { SignInPage } from './pages/SignInPage.tsx';

export function App() {
  const medplum = useMedplum();
  const profile = useMedplumProfile();
  // Setup has to sign in again to open the new household (Medplum can't move a login between
  // projects), so the sign-in page hands over the password it was given. It is held in memory
  // only, for this tab, and dropped once setup is done; after a reload, setup asks for it.
  const [setupCredentials, setSetupCredentials] = useState<Credentials>();

  if (medplum.isLoading()) {
    return (
      <Center h="100vh">
        <Loader />
      </Center>
    );
  }
  if (!profile) {
    return (
      <Routes>
        {/* Where an invited parent chooses their password. */}
        <Route path="/setpassword/:id/:secret" element={<SetPasswordPage />} />
        <Route
          path="*"
          element={
            medplum.getActiveLogin() ? (
              <ReconnectPage />
            ) : (
              <SignInPage onFirstRun={setSetupCredentials} />
            )
          }
        />
      </Routes>
    );
  }
  // Signing in always prefers a household, so landing in Medplum's admin project means
  // no household exists yet: this is a fresh server, and the installer sets it up.
  if (medplum.getProject()?.name === SUPER_ADMIN_PROJECT_NAME) {
    return (
      <SetupPage
        credentials={setupCredentials}
        onDone={() => {
          setSetupCredentials(undefined);
        }}
      />
    );
  }
  return (
    <Routes>
      {/* Keyed by household, so switching households starts afresh: its members, its memory. */}
      <Route element={<AppLayout key={medplum.getProject()?.id} />}>
        <Route index element={<HomePage />} />
        <Route path="members/:id" element={<MemberRoute />}>
          <Route index element={<Navigate to="summary" replace />} />
          <Route path="summary" element={<SummaryPage />} />
          <Route path="documents" element={<DocumentsPage />} />
          <Route path="logs" element={<LogsPage />} />
          <Route path="care-team" element={<CareTeamPage />} />
        </Route>
        <Route path="settings" element={<SettingsPage />} />
        <Route path="import-export" element={<ImportExportPage />} />
        <Route path="updates" element={<UpdatesPage />} />
        {/* Still on the invite link just after choosing a password: on to their own record. */}
        <Route path="setpassword/*" element={<Navigate to={landingPath(medplum)} replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
