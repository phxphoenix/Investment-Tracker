import { z } from "zod";
import { CurrencyCodeSchema } from "./common";

export const BrokerPresetSchema = z.enum([
  "CUSTOM",
  "UNIVERSAL_CSV",
  "XTB",
  "MBANK",
]);
export type BrokerPreset = z.infer<typeof BrokerPresetSchema>;

export const CreateAccountInputSchema = z
  .object({
    name: z.string().trim().min(1, "Account name is required").max(80),
    brokerPreset: BrokerPresetSchema.default("CUSTOM"),
    currency: CurrencyCodeSchema.default("PLN"),
  })
  .strict();
export type CreateAccountInput = z.infer<typeof CreateAccountInputSchema>;

export const UpdateAccountInputSchema = z
  .object({
    name: z.string().trim().min(1, "Account name is required").max(80),
    brokerPreset: BrokerPresetSchema.optional(),
    currency: CurrencyCodeSchema.optional(),
  })
  .strict();
export type UpdateAccountInput = z.infer<typeof UpdateAccountInputSchema>;

export interface BrokerAccountDto {
  id: string;
  name: string;
  brokerPreset: BrokerPreset;
  currency: string;
  createdAt: string;
  transactionCount?: number;
}
