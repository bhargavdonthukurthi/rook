# Employee PII

## Vault configuration

The inspected employee vault covers `salary`, `national_id`,
`passport_number`, and `date_of_birth`. It reads comma-separated Fernet keys
from `PII_ENCRYPTION_KEY`, falling back to `ROOK_PII_KEYS` when the first
variable is absent. Invalid keys are discarded; the vault is enabled only
when at least one valid key remains. The first valid key encrypts new data;
decryption tries the valid keys in order.

When the vault is disabled, the employee save path writes these values into
ordinary columns. When enabled, it seals the selected fields into `pii_enc`
and clears their corresponding plaintext values. This does not imply other
sensitive fields or metadata are encrypted by this vault. Never place keys or
personal data in documentation, examples, or logs.

## Masking and reveal

Masking is controlled by `PII_MASKING`, falling back to `ROOK_PII_MASKING`
when absent; `1`, `true`, and `yes` enable it, and the default is false.
When masking is enabled and reveal is false, response shaping hides salary and
date of birth and masks national ID and passport number. The employee handler
also hides salary from roles other than owner/admin. Explicit PII reveal is
restricted to owner/admin and emits an audit event.

When encrypted PII exists but no configured key can decrypt it, response
shaping returns unavailable values and `pii_unavailable: true`. The response
does not expose the encrypted blob. Key rotation procedures, other PII-bearing
tables, and all metadata fields need separate review.

## Evidence

- [PII vault and masking](../../../rust_api/src/db/pii.rs),
  [employee save and response shaping](../../../rust_api/src/db/employees.rs),
  and [employee access guards](../../../rust_api/src/routes/employees.rs).
- Existing [employee UI tests](../../../frontend/src/features/employees/workforce.test.tsx)
  include masked and revealed UI flows; they do not prove backend encryption.