import { z } from "zod";
import { PlanTierSchema, UserRoleSchema, UserStatusSchema } from "./auth";
import { UuidSchema } from "./common";

export interface AdminUserSummaryDto {
  id: string;
  email: string;
  name: string;
  role: z.infer<typeof UserRoleSchema>;
  status: z.infer<typeof UserStatusSchema>;
  planTier: z.infer<typeof PlanTierSchema>;
  twoFactorEnabled: boolean;
  createdAt: string;
}

export const AdminUpdateUserInputSchema = z
  .object({
    userId: UuidSchema,
    status: UserStatusSchema.optional(),
    planTier: PlanTierSchema.optional(),
    resetTwoFactor: z.boolean().optional(),
  })
  .strict();
export type AdminUpdateUserInput = z.infer<typeof AdminUpdateUserInputSchema>;

export const CreateInviteInputSchema = z
  .object({
    expiresInDays: z.coerce.number().int().min(1).max(90).default(7),
  })
  .strict();
export type CreateInviteInput = z.infer<typeof CreateInviteInputSchema>;

export interface InviteCodeDto {
  id: string;
  codePrefix: string;
  createdBy: string;
  usedBy: string | null;
  expiresAt: string | null;
  usedAt: string | null;
  createdAt: string;
}

export interface CreatedInviteDto extends InviteCodeDto {
  inviteCode: string;
}

export interface AdminAuditLogDto {
  id: string;
  adminId: string;
  targetUserId: string | null;
  consentId: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  metadataJson: Record<string, unknown>;
  createdAt: string;
}

export const StartImpersonationInputSchema = z
  .object({
    consentToken: z.string().trim().min(16).max(256),
  })
  .strict();
export type StartImpersonationInput = z.infer<
  typeof StartImpersonationInputSchema
>;

export interface ImpersonationStatusDto {
  active: boolean;
  targetUserId?: string;
  targetEmail?: string;
  consentId?: string;
  expiresAt?: string;
}
