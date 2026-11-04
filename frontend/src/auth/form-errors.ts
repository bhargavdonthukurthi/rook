import type { FieldValues, Path, UseFormSetError } from "react-hook-form";
import { ApiError } from "../api/errors";
export function mapFormError<T extends FieldValues>(
  error: unknown,
  setError: UseFormSetError<T>,
  fields: readonly Path<T>[],
): void {
  if (error instanceof ApiError)
    for (const field of fields) {
      const message = error.fieldErrors[field];
      if (message) setError(field, { type: "server", message });
    }
}
