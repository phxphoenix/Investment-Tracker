import { z } from "zod";

export const UserRoleSchema = z.enum(["USER", "ADMIN"]);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const UserStatusSchema = z.enum([
  "ACTIVE",
  "SUSPENDED",
  "PENDING_APPROVAL",
]);
export type UserStatus = z.infer<typeof UserStatusSchema>;

export const PlanTierSchema = z.enum(["FREE", "PRO"]);
export type PlanTier = z.infer<typeof PlanTierSchema>;

export const RegisterInputSchema = z
  .object({
    email: z.string().trim().email().max(255),
    password: z.string().min(10, "Password must be at least 10 characters").max(128),
    name: z.string().trim().min(1).max(100),
    inviteCode: z.string().trim().min(4).max(64).optional(),
  })
  .strict();
export type RegisterInput = z.infer<typeof RegisterInputSchema>;

export const CreateConsentInputSchema = z
  .object({
    ttlMinutes: z.coerce.number().int().min(5).max(60).default(30),
  })
  .strict();
export type CreateConsentInput = z.infer<typeof CreateConsentInputSchema>;

export interface ConsentSummaryDto {
  id: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  isActive: boolean;
}

export interface CreatedConsentDto extends ConsentSummaryDto {
  consentToken: string;
}

export interface SessionUserDto {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  status: UserStatus;
  planTier: PlanTier;
  twoFactorEnabled: boolean;
}
