import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { HomeRouteContainer } from './HomeRouteContainer';
import { CabinetRoute } from './CabinetRoute';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { TextsGate } from '../../ui/LazyLoad';
import { RouteContentLoading } from '../../ui/RouteContentLoading';
import type { AppRoutesProps } from './routeTypes';

export type { AppRoutesProps, ResortData } from './routeTypes';

const AdminRouteContainer = React.lazy(() =>
  import('./AdminRouteContainer').then(({ AdminRouteContainer: Component }) => ({
    default: Component,
  }))
);
const InstructorRouteContainer = React.lazy(() =>
  import('./InstructorRouteContainer').then(({ InstructorRouteContainer: Component }) => ({
    default: Component,
  }))
);

const EmailVerificationReturnPage = React.lazy(() =>
  import('../../features/auth').then(({ EmailVerificationReturnPage: Component }) => ({
    default: Component,
  }))
);

const T31bCoursePilotPage = import.meta.env.DEV
  ? React.lazy(() =>
      import('../../dev/t31b-pilot/T31bCoursePilotPage').then(
        ({ T31bCoursePilotPage: Component }) => ({
          default: Component,
        })
      )
    )
  : null;

/** Its code and texts are not in the first download. `CabinetRoute` loads its own. */
const DeferredScreen: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <ErrorBoundary>
    <TextsGate fallback={<RouteContentLoading />}>{children}</TextsGate>
  </ErrorBoundary>
);

/** Route table. Each screen owns its own feature-level container. */
export const AppRoutes: React.FC<AppRoutesProps> = (props) => (
  <React.Suspense fallback={<RouteContentLoading />}>
    <Routes>
      <Route
        path="/admin"
        element={
          <DeferredScreen>
            <AdminRouteContainer />
          </DeferredScreen>
        }
      />
      <Route
        path="/cabinet"
        element={
          <ErrorBoundary>
            <CabinetRoute {...props} />
          </ErrorBoundary>
        }
      />
      <Route
        path="/cabinet/:tab"
        element={
          <ErrorBoundary>
            <CabinetRoute {...props} />
          </ErrorBoundary>
        }
      />
      <Route
        path="/instructor"
        element={
          <DeferredScreen>
            <InstructorRouteContainer />
          </DeferredScreen>
        }
      />
      {import.meta.env.DEV && T31bCoursePilotPage ? (
        <Route path="/__dev/t31b-course-pilot" element={<T31bCoursePilotPage />} />
      ) : null}
      <Route
        path="/email-verified"
        element={
          <DeferredScreen>
            <EmailVerificationReturnPage />
          </DeferredScreen>
        }
      />
      <Route path="/" element={<HomeRouteContainer {...props} />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  </React.Suspense>
);
