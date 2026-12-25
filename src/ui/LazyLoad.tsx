import React, { Suspense } from 'react';
import { ErrorBoundary } from '../app/components/ErrorBoundary';
import { useAllTexts } from '../app/providers/useAllTexts';

interface LazyLoadProps {
  children: React.ReactNode;
  fallback: React.ReactNode;
}

/** Shows the fallback until the texts of the lazily loaded children are here. */
export const TextsGate: React.FC<LazyLoadProps> = ({ children, fallback }) => {
  const { ready, error } = useAllTexts();
  if (error) throw error;
  return <>{ready ? children : fallback}</>;
};

export const LazyLoad: React.FC<LazyLoadProps> = ({ children, fallback }) => (
  <ErrorBoundary>
    <Suspense fallback={fallback}>
      <TextsGate fallback={fallback}>{children}</TextsGate>
    </Suspense>
  </ErrorBoundary>
);
