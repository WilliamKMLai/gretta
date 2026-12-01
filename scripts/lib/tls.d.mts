export const CERT_VALIDITY_DAYS: 365;

export interface CertFilePaths {
  certPath: string;
  keyPath: string;
}

export interface TlsOptions {
  cert: Buffer | string;
  key: Buffer | string;
  ca?: Buffer | string;
}

export interface LoadTlsOptionsParams {
  certDir?: string | undefined;
  days?: number | undefined;
  allowDiskFallback?: boolean | undefined;
  onDiskFallback?: ((error: unknown) => void) | undefined;
}

export interface DevCertsModule {
  getHttpsServerOptions: (daysUntilCertificateExpires?: number) => Promise<TlsOptions>;
  verifyCertificates?: (certFilePath?: string, keyFilePath?: string) => boolean;
  uninstallCaCertificate?: (machine?: boolean, verbose?: boolean) => Promise<void>;
  deleteCertificateFiles?: (certificateDirectory?: string) => void;
}

export function defaultCertDir(home?: string): string;
export function certFilePaths(certDir?: string): CertFilePaths;
export function loadDevCerts(): Promise<DevCertsModule | null>;
export function loadTlsOptions(options?: LoadTlsOptionsParams): Promise<TlsOptions>;
