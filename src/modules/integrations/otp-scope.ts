export const PLATFORM_SIGNUP_OTP_TYPE = "PLATFORM_SIGNUP_OTP" as const;
export const PLATFORM_OWNER_OTP_TYPE = "PLATFORM_OWNER_OTP" as const;
export const OWNER_CONTACT_OTP_PURPOSE = "OWNER_CONTACT_ENROLLMENT" as const;
export const PLATFORM_OWNER_RECOVERY_OTP_TYPE = "PLATFORM_OWNER_RECOVERY_OTP" as const;
export const OWNER_RESET_OTP_PURPOSE = "OWNER_PASSWORD_RECOVERY" as const;
export function isOwnerOtpPurpose(p:string) { return p===OWNER_CONTACT_OTP_PURPOSE || p===OWNER_RESET_OTP_PURPOSE; }
export type ExternalIntegrationScope = "erp" | "otp";

/** Test-only contract. Production Next runtime cannot enable it via an env flag. */
export function ownerOtpQaEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === "test" && env.DRVO_OWNER_OTP_ISOLATED_QA === "1";
}
export function allowsExternalIntegration(type: string, scope: ExternalIntegrationScope): boolean {
  if (type === PLATFORM_OWNER_RECOVERY_OTP_TYPE) return scope === "otp" && ownerOtpQaEnabled() && process.env.DRVO_OWNER_RECOVERY_OTP_QA === "1";
  if (type === PLATFORM_OWNER_OTP_TYPE) return scope === "otp" && ownerOtpQaEnabled();
  return type === "DRVO_ERP" || (type === PLATFORM_SIGNUP_OTP_TYPE && scope === "otp");
}
export function allowsOtpPurpose(type: string, purpose: string): boolean {
  if (purpose === OWNER_RESET_OTP_PURPOSE || type === PLATFORM_OWNER_RECOVERY_OTP_TYPE)
    return allowsExternalIntegration(type,"otp") && type === PLATFORM_OWNER_RECOVERY_OTP_TYPE && purpose === OWNER_RESET_OTP_PURPOSE;
  if (purpose === OWNER_CONTACT_OTP_PURPOSE || type === PLATFORM_OWNER_OTP_TYPE)
    return ownerOtpQaEnabled() && type === PLATFORM_OWNER_OTP_TYPE && purpose === OWNER_CONTACT_OTP_PURPOSE;
  return type === "DRVO_ERP" || (type === PLATFORM_SIGNUP_OTP_TYPE && purpose === "SIGNUP");
}
