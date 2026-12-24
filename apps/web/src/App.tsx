import { Center, Loader } from '@mantine/core';
import { useMedplum, useMedplumProfile } from '@medplum/react-hooks';
import { useState } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { AppLayout } from './AppLayout.tsx';
import { SUPER_ADMIN_PROJECT_NAME, type Credentials } from './auth.ts';
import { HomePage } from './pages/HomePage.tsx';
import { SetPasswordPage } from './pages/invite/SetPasswordPage.tsx';
import { MemberPage } from './pages/member/MemberPage.tsx';
import { SettingsPage } from './pages/settings/SettingsPage.tsx';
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
        <Route path="*" element={<SignInPage onFirstRun={setSetupCredentials} />} />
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
      <Route element={<AppLayout />}>
        <Route index element={<HomePage />} />
        <Route path="members/:id" element={<MemberPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
