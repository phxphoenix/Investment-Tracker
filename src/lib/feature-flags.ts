export interface FeatureFlags {
  inviteOnlyMode: boolean;
  googleOAuth: boolean;
  brokerXlsxImport: boolean;
  adminImpersonation: boolean;
  backgroundSyncEnabled: boolean;
}

function parseBoolEnv(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false;
  }
  return fallback;
}

export function getFeatureFlags(): FeatureFlags {
  return {
    inviteOnlyMode: parseBoolEnv(process.env.FF_INVITE_ONLY_MODE, true),
    googleOAuth: parseBoolEnv(process.env.FF_GOOGLE_OAUTH, false),
    brokerXlsxImport: parseBoolEnv(process.env.FF_BROKER_XLSX_IMPORT, true),
    adminImpersonation: parseBoolEnv(process.env.FF_ADMIN_IMPERSONATION, true),
    backgroundSyncEnabled: parseBoolEnv(
      process.env.FF_BACKGROUND_SYNC_ENABLED,
      true,
    ),
  };
}
