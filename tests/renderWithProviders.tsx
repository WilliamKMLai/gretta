import { FluentProvider, Toaster, webLightTheme } from '@fluentui/react-components';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderOptions, type RenderResult } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { APP_TOASTER_ID } from '../src/components/toaster';

export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

export interface RenderWithProvidersOptions extends Omit<RenderOptions, 'wrapper'> {
  queryClient?: QueryClient | undefined;
}

export interface RenderWithProvidersResult extends RenderResult {
  queryClient: QueryClient;
}

export function renderWithProviders(
  ui: ReactElement,
  options: RenderWithProvidersOptions = {},
): RenderWithProvidersResult {
  const { queryClient = createTestQueryClient(), ...renderOptions } = options;
  function Providers({ children }: { children: ReactNode }): ReactElement {
    return (
      <FluentProvider theme={webLightTheme}>
        <QueryClientProvider client={queryClient}>
          <Toaster toasterId={APP_TOASTER_ID} />
          {children}
        </QueryClientProvider>
      </FluentProvider>
    );
  }
  return {
    ...render(ui, { wrapper: Providers, ...renderOptions }),
    queryClient,
  };
}
