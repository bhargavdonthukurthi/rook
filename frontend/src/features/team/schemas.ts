import { z } from "zod";
import { assignableRoleSchema } from "../../api/contracts";
export const addSchema = z.object({
  display_name: z.string().trim().min(1, "Enter a full name.").max(200),
  email: z.string().trim().min(3, "Enter a work email.").max(254),
  role: assignableRoleSchema,
  password: z.string(),
  create_hr_employee: z.boolean(),
  employee_role: z.string().trim(),
  department: z.string().trim(),
  salary: z
    .string()
    .refine((v) => Number.isFinite(Number(v)), "Enter a number."),
});
export const roleFormSchema = z.object({ role: assignableRoleSchema });
export const passwordSchema = z.object({
  password: z
    .string()
    .max(1024)
    .refine(
      (value) => !value || value.length >= 8,
      "Password must be at least 8 characters.",
    ),
});
export type AddForm = z.infer<typeof addSchema>;
export type RoleForm = z.infer<typeof roleFormSchema>;
export type PasswordForm = z.infer<typeof passwordSchema>;
